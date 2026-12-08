import { seedAlerts, seedItems, spots, users } from './mockData';
import { auth, ApiError } from '../lib/backend';
import type { User } from '../lib/backend';

const KEY='where-dit-go-prototype-v1';
type Store={items:any[]; users:any[]; userId:string|null; alerts:any[]; claims:Record<string,any>; returns:string[]; foundBy:Record<string,string[]>; flags:any[]; theme:string};
const initial:Store={items:seedItems,users:users.map(u=>({...u})),userId:null,alerts:seedAlerts,claims:{},returns:['it-109','it-113'],foundBy:{},flags:[],theme:'light'};
const claimKey=(userId:string,itemId:string)=>`${userId}:${itemId}`;
function getStore():Store {
  try { const saved=localStorage.getItem(KEY); return saved?{...initial,...JSON.parse(saved)}:initial; } catch { return initial; }
}
function save(s:Store){localStorage.setItem(KEY,JSON.stringify(s));}

// ---- Real backend (login) ------------------------------------------------
// Backend users look like { id, name, campus_email, role: 'student'|'faculty', ... }.
// The screens expect the older mock shape, so convert it here.
function toUiUser(u: User) {
  const initials = u.name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
  return {
    id: u.id,
    email: u.campus_email,
    name: u.name,
    role: u.role.charAt(0).toUpperCase() + u.role.slice(1), // 'Student' | 'Faculty'
    department: 'Campus community',
    avatar: initials || '?',
    points: u.points,
    returns: 0,
    contact: u.contact_info ?? '',
    isAdmin: u.is_admin,
  };
}

// The claim, notification and map methods below are still mock and read the signed-in user
// from the local store. Keep that store in step with the real session until they are connected.
function syncMockSession(user: ReturnType<typeof toUiUser> | null) {
  const s = getStore();
  if (!user) {
    s.userId = null;
  } else {
    if (!s.users.some((x) => x.id === user.id)) s.users.push({ ...(s.users[0] || {}), ...user });
    s.userId = user.id;
  }
  save(s);
}

export const api={
  async getItems(){return getStore().items.map(({answers,questions,contact,location,...publicItem})=>publicItem);},
  async getMapItems(userId:string|null){const s=getStore();return s.items.filter(i=>Boolean(userId)&&(i.reporterId===userId||s.claims[claimKey(userId!,i.id)]?.passed)).map(({answers,questions,contact,...visibleItem})=>visibleItem);},
  async getItem(id:string){const {answers,questions,contact,location,...publicItem}=getStore().items.find(i=>i.id===id)||{};return publicItem;},
  async getQuestions(id:string){const s=getStore();const userId=s.userId;if(!userId||!s.claims[claimKey(userId,id)])return [];return s.items.find(i=>i.id===id)?.questions||[];},
  async getUsers(){return getStore().users;},
  async updateCurrentUser(patch:any){const s=getStore();const current=s.users.find(u=>u.id===s.userId);if(!current)return null;Object.assign(current,patch);save(s);return current;},
  // Step 1 of login: email a 6-digit code (in development it is printed in the backend terminal).
  async requestCode(email:string){await auth.requestCode(email);},
  // Step 2: check the code. First-time users get { needsProfile: true } and must resend with name and role.
  async verifyCode(email:string,code:string,name?:string,role?:'student'|'faculty'){const res=await auth.verifyCode(email,code,name,role);if(res.needsProfile||!res.user)return {needsProfile:true as const};const user=toUiUser(res.user);syncMockSession(user);return {needsProfile:false as const,user};},
  // Kept so old call sites fail loudly instead of silently: use requestCode and verifyCode.
  async login(_email:string):Promise<never>{throw Error('login() was replaced by requestCode(email) and verifyCode(email, code).');},
  async getCurrentUser(){try{const {user}=await auth.me();const ui=toUiUser(user);syncMockSession(ui);return ui;}catch(e){if(!(e instanceof ApiError&&e.status===401))console.warn('getCurrentUser failed',e);syncMockSession(null);return null;}},
  async logout(){try{await auth.logout();}catch(e){console.warn('logout failed',e);}syncMockSession(null);},
  async createItem(data:any){const s=getStore();const item={...data,id:`it-${Date.now()}`,status:data.type,reporterId:s.userId||'u1',date:data.date||new Date().toISOString().slice(0,10),time:data.time||new Date().toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'}),returned:false};s.items=[item,...s.items];save(s);return item;},
  async updateItem(id:string,patch:any){const s=getStore();s.items=s.items.map(i=>i.id===id?{...i,...patch}:i);save(s);return s.items.find(i=>i.id===id);},
  async startClaim(id:string){const s=getStore(),userId=s.userId,item=s.items.find(i=>i.id===id);if(!userId)throw Error('Sign in before starting a claim.');if(!item)throw Error('Item not found.');const key=claimKey(userId,id);const existing=s.claims[key];if(existing)return existing;if(['Verified','Returned','Archived'].includes(item.status))throw Error('This report is no longer accepting claims.');s.claims[key]={attempts:0,locked:false,passed:false};if(item.status==='Found')item.status='Claim pending';save(s);return s.claims[key];},
  async attemptClaim(id:string, answers:string[]){const s=getStore(),userId=s.userId,item=s.items.find(i=>i.id===id);if(!userId)throw Error('Sign in before verifying a claim.');if(!item)throw Error('Item not found.');const key=claimKey(userId,id);const claim=s.claims[key]||{attempts:0,locked:false,passed:false};if(claim.locked)return {passed:false,locked:true,attempts:claim.attempts};if(answers.length!==3)throw Error('Answer all three questions before submitting.');claim.attempts++;const normalize=(v:string)=>v.toLowerCase().trim().replace(/[^\p{L}\p{N} ]/gu,'').replace(/\s+/g,' ');const match=(a:string,b:string)=>{const x=normalize(a),y=normalize(b);if(!x||!y)return false;if(x===y||x.includes(y)||y.includes(x))return true;if(Math.abs(x.length-y.length)>1)return false;let d=0,i=0,j=0;while(i<x.length&&j<y.length){if(x[i]===y[j]){i++;j++;}else{d++;if(d>1)return false;if(x.length>=y.length)i++;if(y.length>=x.length)j++;}}return d+(x.length-i)+(y.length-j)<=1;};const score=(item.answers||[]).filter((a:string,index:number)=>match(a,answers[index]||'')).length;claim.passed=score>=2;claim.locked=!claim.passed&&claim.attempts>=3;s.claims[key]=claim;if(claim.passed){s.items=s.items.map(i=>i.id===id?{...i,status:'Verified'}:i);s.alerts.unshift({id:`n-${Date.now()}`,message:`A claim passed verification for ${item.title}.`,time:'Just now',read:false});}else if(claim.locked)s.alerts.unshift({id:`n-${Date.now()}`,message:`A claim was locked after three attempts on ${item.title}.`,time:'Just now',read:false});save(s);const outcome={passed:claim.passed,locked:claim.locked,attempts:claim.attempts};return claim.passed?{...outcome,contact:item.contact,location:item.location}:outcome;},
  async getClaimState(id:string){const s=getStore(),userId=s.userId;if(!userId)return {attempts:0,locked:false,passed:false};const claim=s.claims[claimKey(userId,id)]||{attempts:0,locked:false,passed:false};if(claim.passed){const item=s.items.find(i=>i.id===id);return {...claim,contact:item?.contact,location:item?.location};}return claim;},
  async reportFound(id:string){const s=getStore(),userId=s.userId,item=s.items.find(i=>i.id===id);if(!userId||!item||item.type!=='Lost'||item.reporterId===userId)throw Error('Sign in as someone other than the reporter to send this notice.');const responders=s.foundBy[id]||[];if(!responders.includes(userId))responders.push(userId);s.foundBy[id]=responders;if(item.status==='Lost')item.status='Claim pending';s.alerts.unshift({id:`n-${Date.now()}`,message:`${s.users.find(u=>u.id===userId)?.name||'Someone'} found your lost report: ${item.title}.`,time:'Just now',read:false});save(s);},
  async confirmReturn(id:string){const s=getStore(),userId=s.userId,item=s.items.find(i=>i.id===id);if(!userId||!item)throw Error('Sign in before confirming a return.');const verifiedClaim=Boolean(s.claims[claimKey(userId,id)]?.passed);const lostReportOwner=item.type==='Lost'&&item.reporterId===userId;if(!verifiedClaim&&!lostReportOwner)throw Error('Only the report owner or a verified claimer can confirm this return.');if(s.returns.includes(id))return;s.returns.push(id);s.items=s.items.map(i=>i.id===id?{...i,status:'Returned',returned:true}:i);const finderId=item.type==='Found'?item.reporterId:s.foundBy[id]?.[0];const finder=s.users.find(u=>u.id===finderId);if(finder){finder.points+=1;finder.returns=(finder.returns||0)+1;}s.alerts.unshift({id:`n-${Date.now()}`,message:`The return for ${item.title} was confirmed.`,time:'Just now',read:false});save(s);},
  async flag(id:string,reason:string){const s=getStore();s.flags.unshift({id:`f-${Date.now()}`,itemId:id,reason,time:'Just now'});save(s);},
  async getFlags(){return getStore().flags;},
  async getAlerts(){return getStore().alerts;},
  async markAlertsRead(){const s=getStore();s.alerts=s.alerts.map(a=>({...a,read:true}));save(s);},
  async getTheme(){return getStore().theme;},
  async setTheme(theme:string){const s=getStore();s.theme=theme;save(s);},
  async getClaimHistory(){const s=getStore();const prefix=s.userId?`${s.userId}:`:'';return Object.fromEntries(Object.entries(s.claims).filter(([key])=>prefix&&key.startsWith(prefix)).map(([key,value])=>[key.slice(prefix.length),value]));},
  async createAlert(message:string){const s=getStore();s.alerts.unshift({id:`n-${Date.now()}`,message,time:'Just now',read:false});save(s);},
  spots,
};