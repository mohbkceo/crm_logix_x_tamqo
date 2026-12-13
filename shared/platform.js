export const modules = ["confirmation","design","production","inventory","delivery","subscriptions","marketing","partnerships","quotations","automations"];
export const templates = {
  Ecommerce:["confirmation","inventory","delivery"],
  Manufacturing:["confirmation","design","production","delivery"],
  Digital:["marketing"],
  Subscriptions:["subscriptions"],
  Services:[],
  Retail:["inventory"],
  Mixed:[...modules]
};
export const permissions=["settings","members","catalog","catalog.write","orders","orders.write","confirm","fulfill","finance","channels","audit"];
export const roles={
 Owner:permissions,
 Administrator:permissions,
 "Operations Manager":["catalog","catalog.write","orders","orders.write","confirm","fulfill","audit"],
 "Sales Agent":["catalog","orders","orders.write"],
 "Confirmation Agent":["orders","confirm"],
 "Production Agent":["orders","fulfill"],
 "Finance Manager":["orders","finance"],
 "Marketing Manager":["catalog","channels"],
 Viewer:["catalog","orders"]
};
export const types=["physical","customized","digital","service","subscription","bundle"];
export const channelTypes=["manual","landing","shopify","telegram","website","api","direct","import"];
export const milestones=["new","confirmed","design","production","ready","shipped","delivered","activated","completed"];
