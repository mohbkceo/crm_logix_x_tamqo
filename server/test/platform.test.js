import {test,before,after} from "node:test";
import assert from "node:assert/strict";
import {MongoMemoryReplSet} from "mongodb-memory-server";
import mongoose from "mongoose";
import request from "supertest";
process.env.PLATFORM_ENABLED="true";
const {app}=await import("../src/app.js");
let replica;
before(async()=>{
 replica=await MongoMemoryReplSet.create({replSet:{count:1}});
 await mongoose.connect(replica.getUri("platform_test"));
 await Promise.all(Object.values(mongoose.models).map(m=>m.init()));
});
after(async()=>{await mongoose.disconnect();await replica?.stop()});
const root="/api/platform";
const path=id=>root+"/organizations/"+id;
async function signup(email){
 const agent=request.agent(app);
 await agent.post(root+"/register").send({email,password:"long-test-password",name:"Platform operator"}).expect(204);
 return agent;
}
async function create(agent,template){
 return (await agent.post(root+"/organizations").send({name:template,template,currency:"DZD"}).expect(201)).body._id;
}
test("tenant memberships, team references, invitations, roles and session separation",async()=>{
 const a=await signup("a@example.test"),b=await signup("b@example.test");
 const x=path(await create(a,"Ecommerce")),y=path(await create(b,"Services"));
 await a.get("/api/orders").expect(401);
 await b.get(x+"/brands").expect(403);
 await a.post(x+"/brands").send({name:"One",organizationId:y}).expect(400);
 await a.post(x+"/brands").send({name:"One"}).expect(200);
 const team=(await b.post(y+"/teams").send({name:"Support"})).body;
 const email="b@example.test";
 await a.post(x+"/roles").send({name:"Reader",permissions:["catalog"],scope:"own"}).expect(200);
 await a.post(x+"/invite").send({role:"Reader",email,teamId:team._id}).expect(404);
 const invite=(await a.post(x+"/invite").send({role:"Reader",email}).expect(200)).body;
 await a.post(root+"/accept").send(invite).expect(403);
 await b.post(root+"/accept").send(invite).expect(200);
 await b.post(root+"/accept").send(invite).expect(403);
 assert.equal((await b.get(root+"/me")).body.organizations.length,2);
 await b.get(x+"/members").expect(403);
 await b.get(y+"/members").expect(200);
 await b.post(x+"/brands").send({name:"Bad"}).expect(403);
 await b.post(root+"/logout").expect(204);
 await b.get(y).expect(401);
});
