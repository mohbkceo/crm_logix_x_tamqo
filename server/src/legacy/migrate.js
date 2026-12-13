import mongoose from "mongoose";
import {createHash} from "node:crypto";
import {pathToFileURL} from "node:url";
import {legacyId,legacyModels} from "./partition.js";
import "../models/abexApiTraffic.js";
import "../models/delivery.js";
import "../models/deliveryWebhook.js";
import "../models/media.js";
import "../models/meta.js";
import "../models/telegram.js";
import {User} from "../models/security.js";
import {LogixProduct,TamqoPlan,Order} from "../models/index.js";
import {Brand,Member,Organization,owned} from "../platform/store.js";
import {modules} from "../../../shared/platform.js";

export const LegacyLink=owned("LegacyLink",{source:String,sourceId:mongoose.Schema.Types.ObjectId,snapshot:Object},[{source:1,sourceId:1}]);
const missing={organizationId:{$exists:false}};
const partition={organizationId:legacyId};
async function fingerprint(collection){
 const hash=createHash("sha256");
 let count=0;
 for await(const row of collection.find({},{projection:{organizationId:0}}).sort({_id:1})){
 hash.update(mongoose.mongo.BSON.serialize(row));count++;
 }
 return {count,digest:hash.digest("hex")};
}
async function insertOnce(Model,key,data){
 await Model.collection.updateOne(key,{$setOnInsert:{...data,createdAt:new Date(),updatedAt:new Date(),__v:0}},{upsert:true});
}
async function project(){
 await insertOnce(Organization,{_id:legacyId},{name:"Logix × Tamqo",legacy:true,status:"active",currency:"DZD",template:"Mixed",modules,entitlements:modules});
 const brands={};
 for(const name of ["LOGIX","TAMQO"]){
 const key={...partition,name};
 await insertOnce(Brand,key,{});
 brands[name]=(await Brand.collection.findOne(key))._id;
 }
 for await(const user of User.find().lean().cursor()){
 const {role,businessAccess,permissions,operationalRoles}=user;
 await insertOnce(Member,{...partition,userId:user._id},{name:user.name,role,disabled:user.status!=="ACTIVE",legacyAccess:{businessAccess,permissions,operationalRoles}});
 }
 for(const [model,business,type] of [[LogixProduct,"LOGIX","customized"],[TamqoPlan,"TAMQO","subscription"]]){
 for await(const row of model.find().lean().cursor()){
 await insertOnce(LegacyLink,{...partition,source:model.modelName,sourceId:row._id},{snapshot:{brandId:brands[business],type,name:row.name,price:row.price,active:row.active,...(row.durationDays?{durationDays:row.durationDays}:{})}});
 }
 }
 for await(const order of Order.find().lean().cursor()){
 const allocations=Object.entries(brands).filter(([key])=>order.items.some(i=>i.business===key)).map(([key,brandId])=>({
 brandId,revenue:order[key.toLowerCase()+"Revenue"],refunds:(order.refunds||[]).map(r=>r.allocations?.[key]??0)
 }));
 await insertOnce(LegacyLink,{...partition,source:"Order",sourceId:order._id},{snapshot:{allocations,deliveryCharged:order.deliveryCharged,payment:order.payment}});
 }
}
export async function migrateLegacy({apply=false,report=console.log}={}){
 const org=await Organization.findById(legacyId);
 if(org&&!org.legacy)throw Error("Legacy identifier occupied");
 const baseline=new Map();
 for(const model of [...legacyModels,User]){
 const c=model.collection;
 if(model!==User&&await c.findOne({organizationId:{$exists:true,$ne:legacyId}},{projection:{_id:1}}))throw Error("Unexpected ownership in "+c.name);
 const before=await fingerprint(c);
 baseline.set(model,before);
 report({collection:c.name,count:before.count,missing:model===User?0:await c.countDocuments(missing)});
 }
 if(!apply)return;
 for(const model of [Organization,Brand,Member,LegacyLink])await model.createIndexes();
 for(const model of legacyModels){
 const c=model.collection;
 let batch;
 do{
 batch=await c.find(missing,{projection:{_id:1}}).limit(500).toArray();
 if(batch.length){
 const result=await c.updateMany({...missing,_id:{$in:batch.map(r=>r._id)}},{$set:partition});
 report({collection:c.name,tagged:result.modifiedCount});
 }
 }while(batch.length===500);
 }
 await project();
 for(const [model,before] of baseline){
 const c=model.collection;
 const after=await fingerprint(c);
 if(before.count!==after.count||before.digest!==after.digest||(model!==User&&await c.countDocuments(partition)!==before.count))throw Error("Source changed during rehearsal: "+c.name);
 }
 report({verified:baseline.size});
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const uri=process.env.REHEARSAL_URI;
 if(!/^mongodb:\/\/127\.0\.0\.1:\d+\/rehearsal_[a-zA-Z0-9_]+$/.test(uri))throw Error("Use a local rehearsal database");
 await mongoose.connect(uri,{autoCreate:false,autoIndex:false,directConnection:true});
 try{await migrateLegacy({apply:process.argv.includes("--apply")})}finally{await mongoose.disconnect()}
}
