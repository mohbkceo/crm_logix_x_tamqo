export const ROLES = ['SUPER_ADMIN', 'ADMIN', 'EMPLOYEE'];
export const BUSINESSES = ['LOGIX', 'TAMQO'];
const groups = {
  meta: ['view','manage','rules','events'],
  landingPages: ['view','manage','publish'],
  // Promotional images on customer tracking pages.
  advertisements: ['view','manage','publish'],
  // Look, wording and support contacts of the public order tracking pages.
  trackingPages: ['manage'],
  // Brand AI credentials (OpenAI keys) and generation limits.
  ai: ['manage'],
  autoOrders: ['view','assign','outcome','confirm'],
  tracking: ['view','viewAll','moveToProduction','moveToPreparing','markReady','revertReady','bulkUpdate','assign','uploadDesign','approveDesign'],
  'tracking.issue': ['create','resolve','view'],
  'tracking.issueTypes': ['manage'],
  'tracking.settings': ['manage'],
  'tracking.contacts': ['view'],
  orders: ['viewOwn','viewAll','create','updateOwn','updateAll','deleteOwn','deleteAll','refundOwn','refundAll','confirm','prepare','cancel','createShipment','markReady','refreshTracking'],
  sales: ['viewOwn','viewAll','create','updateOwn','updateAll','deleteOwn','deleteAll'],
  analytics: ['viewOwn','viewBusiness','viewGlobal','export'], partnership: ['view'],
  customers: ['view','update'], expenses: ['view','create','update','delete'], finance: ['viewBalance'],
  imports: ['view','execute'],
  tamqoPlans: ['view','manage'], logixProducts: ['view','manage'], sources: ['view','manage'], wilayas: ['view','manage'],
  deliveryAgencies: ['view','create','update','disable','delete','assignBusinesses','manageRates','manageCredentials','testConnection'],
  deliverySync: ['view','run','configure'],
  users: ['view','create','update','disable','permissions'], sessions: ['viewOwn','revokeOwn'],
  'users.sessions': ['view','revoke'], audit: ['view'], settings: ['view','manage'], registrationKey: ['manage'],
  // Organization platform (multi-tenant) permissions.
  organization: ['view','manage'], members: ['view','manage'], roles: ['manage'],
  catalog: ['view','manage'], workflows: ['view','manage'], automations: ['view','manage'],
  integrations: ['view','manage'],
};
export const P = Object.freeze(Object.fromEntries(Object.entries(groups).map(([resource, actions]) => [resource, Object.freeze(Object.fromEntries(actions.map(action => [action, `${resource}.${action}`])))])));
export const PERMISSIONS = Object.freeze(Object.values(P).flatMap(Object.values));
export const can = (user, permission) => Boolean(user && (user.role === 'SUPER_ADMIN' || user.permissions?.includes(permission)));
export const hasBusinessAccess = (user, business) => Boolean(user && (user.role === 'SUPER_ADMIN' || (business === 'PARTNERSHIP' ? (user.organizationBrands || BUSINESSES).every(b => user.businessAccess?.includes(b)) : user.businessAccess?.includes(business))));
