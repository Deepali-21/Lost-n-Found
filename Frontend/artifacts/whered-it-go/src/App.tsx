import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, Route, Switch, useLocation, useRoute } from 'wouter';
import { Search, Bell, UserRound, MapPinned, Plus, Moon, Sun, X, ShieldCheck, LockKeyhole, Flag, MapPin, Clock3, ChevronRight, KeyRound, LogOut, SlidersHorizontal, Pencil, Archive, CheckCircle2 } from 'lucide-react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { api } from './services/api';


type Item = any;
const navItems=[['Browse','/'],['Campus map','/map'],['Leaderboard','/leaderboard'],['Alerts','/alerts']];
const categories=['All categories','Accessories','Bags','Books','Clothing','Electronics','ID & cards','Jewelry','Keys','Other'];
const statusList=['Any status','Lost','Found','Claim pending','Returned','Archived'];
const places=['Any location',...api.spots];

function trailFor(status:string) {
  const step=status==='Returned'?3:status==='Verified'?2:status==='Claim pending'?1:0;
  return <div className="trail" aria-label={`Lifecycle: ${status}`}><div className={`trail-step ${step>=0?'current':''}`}><i className="trail-dot"/><i className="trail-line"/></div><div className={`trail-step ${step>=1?'done':''}`}><i className="trail-dot"/><i className="trail-line"/></div><div className={`trail-step ${step>=2?'done':''}`}><i className="trail-dot"/><i className="trail-line"/></div><div className={`trail-step ${step>=3?'done':''}`}><i className="trail-dot"/></div></div>;
}
function TagCard({item}: {item:Item}) {
  const type=item.type?.toLowerCase()==='lost'?'lost':'found';
  return <Link href={`/item/${item.id}`} className={`tag-card ${type}`} data-testid={`card-item-${item.id}`}><i className="tag-string" aria-hidden="true"/><div className="tag-top"><span className="type-label">{item.type} item</span><span className={`stamp ${item.status==='Returned'?'returned':''}`}>{item.status}</span></div><h3>{item.title}</h3><p>{item.description}</p><div className="tag-meta"><span><MapPin size={13} style={{verticalAlign:'-2px'}}/> {item.place}</span><span>{item.date}</span></div>{trailFor(item.status)}</Link>;
}
function Toast({message,onDone}:{message:string;onDone:()=>void}) { useEffect(()=>{if(!message)return;const timer=setTimeout(onDone,3200);return()=>clearTimeout(timer)},[message,onDone]);return message?<div className="toast" role="status">{message}</div>:null; }
function CampusMap({ items = [], onSelect }: { items?: Item[]; onSelect?: (place: string) => void }) {
  const mapRef = useRef<HTMLDivElement | null>(null);
  const instanceRef = useRef<L.Map | null>(null);
  const markersRef = useRef<L.LayerGroup | null>(null);
  const fittedRef = useRef(false);
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  const [spots, setSpots] = useState<{ id: number; name: string; latitude: number; longitude: number; isSafeDefault: boolean }[]>([]);

  useEffect(() => {
    api.getLocations().then((locs) => {
      if (locs.length) setSpots(locs);
    });
  }, []);

  useEffect(() => {
    if (!mapRef.current || instanceRef.current) return;
    const map = L.map(mapRef.current).setView([12.9410, 77.5655], 17);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
      maxZoom: 19,
    }).addTo(map);
    markersRef.current = L.layerGroup().addTo(map);
    instanceRef.current = map;

    return () => {
      map.stop();
      map.remove();
      instanceRef.current = null;
      markersRef.current = null;
      fittedRef.current = false;
    };
  }, []);

  useEffect(() => {
    const map = instanceRef.current;
    const layer = markersRef.current;
    if (!map || !layer || !spots.length) return;

    layer.clearLayers();
    const bounds: [number, number][] = [];

    spots.forEach((spot) => {
      const matchingItems = items.filter((it: Item) => it.location?.toLowerCase() === spot.name.toLowerCase());
      const bg = matchingItems.length ? '#c93c54' : spot.isSafeDefault ? '#ffc933' : '#0e8a8c';
      const textColor = matchingItems.length || !spot.isSafeDefault ? '#ffffff' : '#14213d';

            const icon = L.divIcon({
        className: 'campus-pin-wrapper',
        html: `<div style="display:inline-block;background:${bg};color:${textColor};border:2px solid #14213d;border-radius:999px;padding:4px 10px;font-size:11px;font-weight:700;white-space:nowrap;box-shadow:0 2px 6px rgba(0,0,0,0.28);transform:translate(-50%,-50%);">${spot.name}${matchingItems.length ? ` (${matchingItems.length})` : ''}</div>`,
        iconSize: [0, 0],
        iconAnchor: [0, 0],
      });


      const marker = L.marker([spot.latitude, spot.longitude], { icon }).addTo(layer);
      const popup = matchingItems.length
        ? `<strong>${spot.name}</strong><br/>${matchingItems.map((m) => `• ${m.title}`).join('<br/>')}`
        : `<strong>${spot.name}</strong>${spot.isSafeDefault ? '<br/>Safe Handoff Spot' : ''}`;
      marker.bindPopup(popup);
      marker.on('click', () => onSelectRef.current?.(spot.name));

      bounds.push([spot.latitude, spot.longitude]);
    });

    if (!fittedRef.current) {
      fittedRef.current = true;
      if (bounds.length === 1) {
        map.setView(bounds[0], 17, { animate: false });
      } else if (bounds.length > 1) {
        map.fitBounds(bounds, { padding: [80, 80], maxZoom: 18, animate: false });
      }
    }
  }, [spots, items]);

  return (
    <div
      ref={mapRef}
      className="map-svg"
      style={{ height: 420, width: '100%', borderRadius: 18, zIndex: 1 }}
      aria-label="Interactive campus map with named campus places"
    />
  );
}



function NotFoundPage(){return <div className="empty"><h2>That tag is out of circulation</h2><p>This page may have moved or the report may have been removed.</p><Link className="btn yellow" href="/">Back to browse</Link></div>}

function App() {
  const [path,setPath]=useLocation();
  const [items,setItems]=useState<Item[]>([]);
  const [user,setUser]=useState<any>(null);
  const [alerts,setAlerts]=useState<any[]>([]);
  const [revision,setRevision]=useState(0);
  const [toast,setToast]=useState('');
  const [celebration,setCelebration]=useState(false);
  const [theme,setTheme]=useState('light');
  const [search,setSearch]=useState('');
  const [typeFilter,setTypeFilter]=useState('All');
  const [category,setCategory]=useState('All categories');
  const [status,setStatus]=useState('Any status');
  const [place,setPlace]=useState('Any location');
  const [dateRange,setDateRange]=useState('Any time');
  const [filtersInitialized,setFiltersInitialized]=useState(false);
  const [filtersOpen,setFiltersOpen]=useState(false);
  const notify=(message:string)=>setToast(message);
  const refresh=()=>setRevision(v=>v+1);
  useEffect(()=>{const useDark=theme==='dark'||(theme==='system'&&window.matchMedia('(prefers-color-scheme: dark)').matches);document.documentElement.classList.toggle('dark',useDark)},[theme]);
  useEffect(()=>{api.getItems().then(setItems);api.getCurrentUser().then(setUser);api.getAlerts().then(setAlerts);api.getTheme().then(value=>{setTheme(value);document.documentElement.classList.toggle('dark',value==='dark')})},[revision]);

  useEffect(()=>{const params=new URLSearchParams(window.location.search);setSearch(params.get('q')||'');setTypeFilter(params.get('type')||'All');setCategory(params.get('category')||'All categories');setStatus(params.get('status')||'Any status');setPlace(params.get('place')||'Any location');setDateRange(params.get('date')||'Any time');setFiltersInitialized(true)},[]);
  useEffect(()=>{if(!filtersInitialized||path!=='/')return;const p=new URLSearchParams();if(search)p.set('q',search);if(typeFilter!=='All')p.set('type',typeFilter);if(category!=='All categories')p.set('category',category);if(status!=='Any status')p.set('status',status);if(place!=='Any location')p.set('place',place);if(dateRange!=='Any time')p.set('date',dateRange);const query=p.toString();window.history.replaceState(null,'',`/${query?`?${query}`:''}`)},[filtersInitialized,search,typeFilter,category,status,place,dateRange,path]);
  const filtered=useMemo(()=>items.filter(item=>{
    const q=search.trim().toLowerCase();
    return (!q||`${item.title} ${item.description} ${item.place} ${item.category}`.toLowerCase().includes(q))&&(typeFilter==='All'||item.type===typeFilter)&&(category==='All categories'||item.category===category)&&(status==='Any status'||item.status===status)&&(place==='Any location'||item.place===place)&& (dateRange==='Any time'||(dateRange==='This week'?new Date(item.date)>new Date(Date.now()-7*86400000):new Date(item.date)>new Date(Date.now()-30*86400000)));
  }),[items,search,typeFilter,category,status,place,dateRange]);
  const doTheme=async()=>{const next=theme==='dark'?'light':'dark';setTheme(next);document.documentElement.classList.toggle('dark',next==='dark');await api.setTheme(next)};
  const needAuth=(to:string)=>{if(!user){sessionStorage.setItem('after-login',to);setPath('/auth')}else setPath(to)};
  const clearFilters=(event:any)=>{const label=event?.currentTarget?.textContent?.trim()||'';if(label.startsWith('Search:'))setSearch('');else if(label.startsWith('Type:'))setTypeFilter('All');else if(label.startsWith('Category:'))setCategory('All categories');else if(label.startsWith('Status:'))setStatus('Any status');else if(label.startsWith('Location:'))setPlace('Any location');else if(label.startsWith('Date:'))setDateRange('Any time');else{setSearch('');setTypeFilter('All');setCategory('All categories');setStatus('Any status');setPlace('Any location');setDateRange('Any time')}};
  const unread=alerts.filter(a=>!a.read).length;
  const showBrowse=!['/profile','/auth'].includes(path);
  const SharedBrowse=()=> <div className="browsebar" role="search"><div className="search-wrap"><Search size={19}/><input aria-label="Search by item, place or colour" placeholder="Search by item, place or colour" value={search} onChange={e=>setSearch(e.target.value)} data-testid="input-search"/></div><button className="btn outline small mobile-filter" onClick={()=>setFiltersOpen(!filtersOpen)} aria-expanded={filtersOpen}><SlidersHorizontal size={15}/> Filters</button><div className={`filters ${filtersOpen?'open':''}`}><div className="segmented" aria-label="Filter by report type">{['All','Lost','Found'].map(t=><button key={t} className={typeFilter===t?'selected':''} onClick={()=>setTypeFilter(t)}>{t}</button>)}</div><select aria-label="Category" value={category} onChange={e=>setCategory(e.target.value)}>{categories.map(c=><option key={c}>{c}</option>)}</select><select aria-label="Status" value={status} onChange={e=>setStatus(e.target.value)}>{statusList.map(s=><option key={s}>{s}</option>)}</select><select aria-label="Campus location" value={place} onChange={e=>setPlace(e.target.value)}>{places.map(s=><option key={s}>{s}</option>)}</select><select aria-label="Date range" value={dateRange} onChange={e=>setDateRange(e.target.value)}>{['Any time','This week','This month'].map(s=><option key={s}>{s}</option>)}</select></div></div>;
  const chips=[search&&`Search: ${search}`,typeFilter!=='All'&&`Type: ${typeFilter}`,category!=='All categories'&&`Category: ${category}`,status!=='Any status'&&`Status: ${status}`,place!=='Any location'&&`Location: ${place}`,dateRange!=='Any time'&&`Date: ${dateRange}`].filter(Boolean) as string[];
  function Shell({children}:{children:any}) {
    return <div className="app">{celebration&&<div className="confetti" aria-hidden="true">{Array.from({length:24},(_,i)=><i key={i} style={{left:`${(i*37)%100}%`,animationDelay:`${(i%8)*.06}s`,background:['var(--yellow)','var(--teal)','var(--coral)','var(--sky)'][i%4]}}/>)}</div>}<header className="nav"><div className="nav-inner"><Link href="/" className="brand"><span className="brand-mark"><MapPinned size={20}/></span>Where’d it go?</Link><nav className="desktop-links">{navItems.map(([label,href])=><Link href={href} key={href} className={path===href?'active':''}>{label}</Link>)}{user?.isAdmin&&<Link href="/admin">Desk admin</Link>}</nav><div className="nav-actions"><button className="icon-btn" aria-label={theme==='dark'?'Switch to light theme':'Switch to dark theme'} onClick={doTheme}>{theme==='dark'?<Sun size={17}/>:<Moon size={17}/>}</button><Link href="/alerts" className="icon-btn" aria-label={`Notifications, ${unread} unread`}><Bell size={17}/>{unread>0&&<span style={{position:'absolute',top:5,right:5,width:8,height:8,background:'var(--coral)',borderRadius:'50%'}}/>}</Link>{user?<Link href="/profile" className="icon-btn" aria-label="Profile"><UserRound size={17}/></Link>:<Link href="/auth" className="btn small sign-link">Campus sign in</Link>}</div></div></header><main className="main">{showBrowse&&<><SharedBrowse/>{chips.length>0&&<div className="filter-chips">{chips.map(chip=><button key={chip} className="chip" onClick={clearFilters}>{chip}<X size={12}/></button>)}<button className="chip" onClick={clearFilters}>Clear all</button></div>}</>}{children}</main><nav className="mobile-nav" aria-label="Mobile navigation">{[['Browse','/',Search],['Map','/map',MapPinned],['Report','/report',Plus],['Alerts','/alerts',Bell],['Profile','/profile',UserRound]].map(([label,href,Icon]:any)=><Link href={href} key={href} className={path===href?'active':''} onClick={href==='/report'?((e:any)=>{e.preventDefault();needAuth('/report')}):undefined}><Icon size={19}/>{label}</Link>)}</nav><footer className="footer-note">A prototype campus information desk · No photos, ever · Contact details unlock only after verification</footer><Toast message={toast} onDone={()=>setToast('')}/></div>;
  }
  function HomePage(){
    const now=new Date();
    const returnedThisMonth=items.filter(i=>i.status==='Returned'&&new Date(i.date).getMonth()===now.getMonth()&&new Date(i.date).getFullYear()===now.getFullYear()).length;
    return <>
      <section className="hero"><div className="hero-copy"><h1>Lost something?<br/>Found something?<br/>Start here.</h1><p>A friendly campus desk for getting the right things back to the right people.</p><div className="hero-actions"><button className="btn yellow" onClick={()=>needAuth('/report?type=Lost')}><Search size={17}/> I lost something</button><button className="btn outline" style={{color:'white',borderColor:'#ffffff70'}} onClick={()=>needAuth('/report?type=Found')}><Plus size={17}/> I found something</button></div></div><div className="hero-visual" aria-hidden="true"><div className="hero-tag"><strong>FOUND<br/>ON CAMPUS</strong><small>ITEM TAG · No. 2084</small><div className="hero-tag-line"/><div className="hero-tag-line" style={{width:'65%'}}/></div></div></section>
      <div className="home-meta"><div><h2>Recently reported</h2><span className="count-note">A little help goes a long way.</span></div><div className="count-note"><strong>{returnedThisMonth}</strong> items returned this month</div></div>
      {filtered.length?<div className="item-grid">{filtered.map(item=><TagCard key={item.id} item={item}/>)}</div>:<div className="empty"><h3>Nothing lost near this spot right now.</h3><p>Try a wider search, or tell the campus desk what you found.</p><button className="btn yellow" onClick={()=>needAuth('/report')}>Report an item</button></div>}
    </>;
  }
  function AuthPage() {
    const [email, setEmail] = useState('');
    const [otp, setOtp] = useState('');
    const [name, setName] = useState('');
    const [role, setRole] = useState<'student' | 'faculty'>('student');
    const [stage, setStage] = useState<'email' | 'code' | 'profile'>('email');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');

    const finishLogin = () => {
      refresh();
      notify('You’re signed in.');
      setPath(sessionStorage.getItem('after-login') || '/profile');
      sessionStorage.removeItem('after-login');
    };

    const send = async (e: any) => {
      e.preventDefault();
      if (busy) return;
      setError('');
      setBusy(true);
      try {
        await api.requestCode(email.trim());
        setStage('code');
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not send login code.');
      } finally {
        setBusy(false);
      }
    };

    const verify = async (e: any) => {
      e.preventDefault();
      if (busy) return;
      setError('');
      setBusy(true);
      try {
        const res = await api.verifyCode(email.trim(), otp.trim());
        if (res.needsProfile) {
          setStage('profile');
        } else {
          finishLogin();
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Invalid or expired code.');
      } finally {
        setBusy(false);
      }
    };

    const completeProfile = async (e: any) => {
      e.preventDefault();
      if (busy || !name.trim()) return;
      setError('');
      setBusy(true);
      try {
        const res = await api.verifyCode(email.trim(), otp.trim(), name.trim(), role);
        if (!res.needsProfile) finishLogin();
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not complete profile.');
      } finally {
        setBusy(false);
      }
    };

    return (
      <div className="auth-wrap">
        <section className="auth-card">
          <div className="brand" style={{ marginBottom: 22 }}>
            <span className="brand-mark"><MapPinned size={20} /></span>
            Where’d it go?
          </div>

          <h1 className="page-title">
            {stage === 'email' && 'Sign in with your campus email'}
            {stage === 'code' && 'Check your campus inbox'}
            {stage === 'profile' && 'Finish your campus profile'}
          </h1>

          <p style={{ color: 'var(--muted)', lineHeight: 1.6 }}>
            {stage === 'email' && 'Browse freely. Sign in when you are ready to report or claim an item.'}
            {stage === 'code' && `We sent a 6-digit code to ${email}. (Check the backend terminal while developing.)`}
            {stage === 'profile' && 'First-time sign-in: tell the campus desk your name and role.'}
          </p>

          {stage === 'email' && (
            <form onSubmit={send}>
              <div className="field">
                <label htmlFor="email">Campus email</label>
                <input
                  id="email"
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@college.edu"
                  required
                />
              </div>
              {error && <p role="alert" style={{ color: 'var(--coral)' }}>{error}</p>}
              <button className="btn yellow" style={{ width: '100%' }} disabled={busy}>
                {busy ? 'Sending…' : 'Send login code'}
              </button>
            </form>
          )}

          {stage === 'code' && (
            <form onSubmit={verify}>
              <div className="field">
                <label htmlFor="otp">Six-digit code</label>
                <input
                  id="otp"
                  value={otp}
                  onChange={(e) => setOtp(e.target.value)}
                  inputMode="numeric"
                  maxLength={6}
                  placeholder="123456"
                  autoFocus
                  required
                />
              </div>
              {error && <p role="alert" style={{ color: 'var(--coral)' }}>{error}</p>}
              <button className="btn yellow" style={{ width: '100%', marginTop: 16 }} disabled={busy}>
                {busy ? 'Verifying…' : 'Verify email'}
              </button>
              <button
                type="button"
                className="btn outline"
                style={{ width: '100%', marginTop: 8 }}
                onClick={() => { setStage('email'); setOtp(''); setError(''); }}
              >
                Change email
              </button>
            </form>
          )}

          {stage === 'profile' && (
            <form onSubmit={completeProfile}>
              <div className="field">
                <label htmlFor="full-name">Full name</label>
                <input
                  id="full-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Priya Sharma"
                  autoFocus
                  required
                />
              </div>
              <div className="field">
                <label htmlFor="role">Campus role</label>
                <select id="role" value={role} onChange={(e) => setRole(e.target.value as 'student' | 'faculty')}>
                  <option value="student">Student</option>
                  <option value="faculty">Faculty</option>
                </select>
              </div>
              {error && <p role="alert" style={{ color: 'var(--coral)' }}>{error}</p>}
              <button className="btn yellow" style={{ width: '100%', marginTop: 16 }} disabled={busy || !name.trim()}>
                {busy ? 'Saving…' : 'Complete sign in'}
              </button>
            </form>
          )}
        </section>
      </div>
    );
  }


  function ItemPage({id}:{id:string}){
    const item=items.find(i=>i.id===id);
    const [flagging,setFlagging]=useState(false),[reason,setReason]=useState('');
    if(!item)return <NotFoundPage/>;
    const own=Boolean(user&&item.reporterId===user.id);
    async function flag(){if(!reason)return;await api.flag(id,reason);setFlagging(false);notify('Thanks. The campus desk received your flag.');}
    async function notifyOwner(){if(!user){sessionStorage.setItem('after-login',`/item/${id}`);setPath('/auth');return;}await api.reportFound(id);refresh();notify('The report owner was notified. Follow up through campus email.');}
    async function confirmLostReturn(){await api.confirmReturn(id);refresh();setCelebration(true);setTimeout(()=>setCelebration(false),1500);notify('Return confirmed. The finder earned one point.');}
    return <>
      <div className="page-head"><div><div className="type-label" style={{color:item.type==='Lost'?'var(--coral)':'var(--teal)'}}>{item.type} item · {item.category}</div><h1 className="page-title">{item.title}</h1><p>{item.description}</p></div><span className={`stamp ${item.status==='Returned'?'returned':''}`}>{item.status}</span></div>
      <div className="two-col">
        <div className="content-stack">
          <section className="panel"><h2 style={{fontFamily:'var(--font-display)',marginTop:0}}>Report details</h2><p><MapPin size={15}/> Reported near <strong>{item.place}</strong></p><p><Clock3 size={15}/> {item.date} at {item.time}</p><h3>Item trail</h3>{trailFor(item.status)}<div className="count-note" style={{display:'flex',justifyContent:'space-between',marginTop:7}}><span>Reported</span><span>Claim pending</span><span>Verified</span><span>Returned</span></div></section>
          {own&&<section className="panel"><h3>Your report controls</h3><div className="hero-actions">
            <button className="btn outline small" onClick={()=>{const next=prompt('Update the public description',item.description);if(next){api.updateItem(id,{description:next}).then(()=>{refresh();notify('Report updated.')})}}}><Pencil size={15}/> Edit report</button>
            <button className="btn outline small" onClick={()=>{const next=prompt('Choose a campus place',item.place);if(next){api.updateItem(id,{location:next}).then(()=>{refresh();notify('Item location updated.')})}}}><MapPin size={15}/> Update location</button>
            {item.type==='Found'&&item.rawStatus==='verified'&&<button className="btn yellow small" onClick={async()=>{try{await api.requestReturn(id);refresh();notify('Handover requested. Ask the owner to confirm.');}catch(e:any){notify(e?.message||'Could not request handover.');}}}><CheckCircle2 size={15}/> Request handover confirmation</button>}
            {item.type==='Lost'&&!['Returned','Archived'].includes(item.status)&&<button className="btn yellow small" onClick={confirmLostReturn}><CheckCircle2 size={15}/> Confirm I got it back</button>}
            {!['Returned','Archived'].includes(item.status)&&<button className="btn outline small" onClick={async()=>{await api.updateItem(id,{status:'Archived'});refresh();notify('Report closed.')}}><Archive size={15}/> Close report</button>}
          </div></section>}
        </div>
        <aside className="content-stack">
          <section className="panel"><div style={{display:'flex',gap:12,alignItems:'center'}}><LockKeyhole size={21}/><h3 style={{margin:0}}>Private until verified</h3></div><p style={{color:'var(--muted)',lineHeight:1.55}}>Contact details and exact location unlock after verification. No photos or identifying details appear on public listings.</p>
            {item.type==='Found'&&!['Returned','Archived'].includes(item.status)&&!own&&<button className="btn yellow" style={{width:'100%'}} onClick={()=>needAuth(`/claim/${id}`)}><KeyRound size={17}/> Claim this item</button>}
            {item.type==='Lost'&&!['Returned','Archived'].includes(item.status)&&!own&&<button className="btn yellow" style={{width:'100%'}} onClick={notifyOwner}>I found this</button>}
            {own&&<p className="help">Your report is tied to your campus account. Others see only the public details until verification.</p>}
          </section>
          <button className="btn outline" style={{width:'100%'}} onClick={()=>setFlagging(!flagging)}><Flag size={16}/> Report or flag this listing</button>
          {flagging&&<section className="panel"><div className="field"><label htmlFor="flag">Why are you flagging this?</label><select id="flag" value={reason} onChange={e=>setReason(e.target.value)}><option value="">Choose a reason</option><option>Personal information</option><option>Inaccurate or duplicate</option><option>Unsafe handoff</option><option>Other concern</option></select></div><button className="btn danger small" onClick={flag}>Send flag to desk</button></section>}
        </aside>
      </div>
    </>;
  }
  function ReportPage(){
    const requestedType=new URLSearchParams(window.location.search).get('type');
    const [step,setStep]=useState(0),[kind,setKind]=useState(requestedType==='Found'?'Found':'Lost'),[title,setTitle]=useState(''),[description,setDescription]=useState(''),[categoryValue,setCategoryValue]=useState('Accessories'),[place,setPlace]=useState('Main Library desk'),[whereNow,setWhereNow]=useState('Security Office'),[date,setDate]=useState(new Date().toISOString().slice(0,10)),[time,setTime]=useState(new Date().toTimeString().slice(0,5)),[questions,setQuestions]=useState(['','','']),[answers,setAnswers]=useState(['','','']),[done,setDone]=useState(false),[newReport,setNewReport]=useState<Item|null>(null), [submitError, setSubmitError] = useState(''), [warnings, setWarnings] = useState<{ position: number; reason: string }[]>([]);
    const reviewStep=kind==='Found'?2:1;
    const repeated=questions.map(q=>q&&description&&q.toLowerCase().split(/\W+/).filter(w=>w.length>3).some(w=>description.toLowerCase().includes(w)));
    async function submit(ignoreWarnings = false) {
  setSubmitError('');
  setWarnings([]);
  try {
    const created = await api.createItem({
      type: kind,
      category: categoryValue,
      title: title.trim(),
      description: description.trim(),
      place,
      location: kind === 'Found' ? whereNow : place,
      date,
      time,
      questions: kind === 'Found' ? questions : [],
      answers: kind === 'Found' ? answers : [],
      contact: user?.contact || user?.email,
      ignoreWarnings,
    });
    setNewReport(created);
    refresh();
    setDone(true);
    notify('Your report is on the campus board.');
  } catch (err: any) {
    if (err?.status === 422 && err?.body?.overlapWarnings) {
      setWarnings(err.body.overlapWarnings);
      setSubmitError(err.message);
    } else if (err?.body?.details?.length) {
      setSubmitError(err.body.details.join(' '));
    } else {
      setSubmitError(err instanceof Error ? err.message : 'Could not post report.');
    }
  }
}

    if(done)return <section className="panel report-success" style={{maxWidth:700,margin:'40px auto',textAlign:'center'}}><h1 className="page-title">Your tag is on the board</h1><p>Keep an eye on your alerts. Private details stay tucked away until someone proves it is theirs.</p>{newReport&&<div className="tag-arrival"><TagCard item={newReport}/></div>}<button className="btn yellow" onClick={()=>setPath('/')}>Browse reports</button></section>;
    return <>
      <div className="page-head"><div><h1 className="page-title">Add a report</h1><p>Keep public details broad. Your private answers are the proof only the owner can provide.</p></div></div>
      <div className="step-row">{['Public details',...(kind==='Found'?['Private questions']:[]),'Review'].map((label,i)=><div className={`step-pill ${step===i?'active':''}`} key={label}><span>{i+1}</span>{label}</div>)}</div>
      <section className="panel" style={{maxWidth:850}}>
        {step===0&&<>
          <div className="segmented" style={{width:'fit-content',marginBottom:18}}>{['Lost','Found'].map(t=><button key={t} className={kind===t?'selected':''} onClick={()=>{setKind(t);setPlace('Library desk');setWhereNow('Security office');setStep(0)}}>{t}</button>)}</div>
          <div className="field"><label htmlFor="title">What are you reporting?</label><input id="title" value={title} onChange={e=>setTitle(e.target.value)} placeholder="For example, stainless steel bottle" required/></div>
          <div className="field"><label htmlFor="category">Category</label><select id="category" value={categoryValue} onChange={e=>setCategoryValue(e.target.value)}>{categories.slice(1).map(c=><option key={c}>{c}</option>)}</select></div>
          <div className="field"><label htmlFor="description">Public description</label><textarea id="description" value={description} onChange={e=>setDescription(e.target.value)} placeholder="A general description, like size or broad colour."/><small>Keep it broad. Add no photos and no unique marks, so only the real owner can prove it’s theirs.</small></div>
          <div className="split"><div className="field"><label htmlFor="where">Last seen / found near</label><select id="where" value={place} onChange={e=>setPlace(e.target.value)}>{api.spots.map((s:string)=><option key={s}>{s}</option>)}</select></div><div className="split"><div className="field"><label htmlFor="date">Date</label><input id="date" type="date" value={date} onChange={e=>setDate(e.target.value)}/></div><div className="field"><label htmlFor="time">Time</label><input id="time" type="time" value={time} onChange={e=>setTime(e.target.value)}/></div></div></div>
          <button className="btn yellow" disabled={!title.trim()||!description.trim()} onClick={()=>setStep(kind==='Found'?1:reviewStep)}>Continue</button>
        </>}
        {kind==='Found'&&step===1&&<>
          <div className="notice"><strong>Safe handoff:</strong> Prefer not to meet strangers? Leave it at security.</div>
          <div className="field" style={{marginTop:17}}><label htmlFor="secure-location">Where is the item now?</label><select id="secure-location" value={whereNow} onChange={e=>setWhereNow(e.target.value)}>{api.spots.map((s:string)=><option key={s}>{s}</option>)}</select></div>
          <p className="help">Write three questions about details missing from your public description. Answers stay private.</p>
          {questions.map((q,i)=><div className="question-card" key={i}><h4>Proof question {i+1}</h4><div className="field"><label htmlFor={`q${i}`}>Ask about something hidden</label><input id={`q${i}`} value={q} onChange={e=>setQuestions(questions.map((x,j)=>j===i?e.target.value:x))} placeholder={['What is tucked in the side pocket?','What is the color of the small sticker?','What is written inside?'][i]}/></div><div className="field"><label htmlFor={`a${i}`}>Your private answer</label><input id={`a${i}`} value={answers[i]} onChange={e=>setAnswers(answers.map((x,j)=>j===i?e.target.value:x))} placeholder="Only you know this"/></div>{repeated[i]&&<div className="notice" role="alert">This question can be answered from the public text. Ask about something hidden, like a sticker, dent or what’s inside.</div>}</div>)}
          <p className="help">Good prompts: a mark on the underside, a hidden pocket contents, a phrase on a label.</p>
          <div className="hero-actions"><button className="btn outline" onClick={()=>setStep(0)}>Back</button><button className="btn yellow" disabled={questions.some(q=>!q.trim())||answers.some(a=>!a.trim())} onClick={()=>setStep(2)}>Review private details</button></div>
        </>}
                {step===reviewStep&&<>
          <h2 style={{fontFamily:'var(--font-display)'}}>Check your tag before posting</h2><p>Exactly what will be visible, and what stays with you.</p>
          <div className="split"><section className="panel"><div className="type-label">Public</div><h3>{title||'Your item'}</h3><p>{description}</p><p>{categoryValue} · {place} · {date} at {time}</p></section><section className="panel"><div style={{display:'flex',gap:8,alignItems:'center'}}><LockKeyhole size={16}/><strong>Private</strong></div>{kind==='Found'?<><p><strong>Exact handoff location:</strong> {whereNow}</p><p>Finder contact: only revealed after successful verification.</p>{questions.map((q,i)=><p key={q}><strong>{q}</strong><br/><span className="help">Private answer: {answers[i]}</span></p>)}</>:<p>Contact information and exact location will not appear in public.</p>}</section></div>
          {submitError && (
            <div role="alert" className="notice" style={{ marginTop: 16, borderColor: 'var(--coral)' }}>
              <strong>{submitError}</strong>
              {warnings.map((w) => (
                <div key={w.position}>Question {w.position}: {w.reason}</div>
              ))}
            </div>
          )}
          <div className="hero-actions" style={{marginTop:20}}>
            <button className="btn outline" onClick={()=>setStep(kind==='Found'?1:0)}>Edit details</button>
            <button className="btn yellow" onClick={()=>submit(false)}>Post this report</button>
            {warnings.length > 0 && (
              <button className="btn outline" onClick={()=>submit(true)}>Post anyway</button>
            )}
          </div>
        </>}
      </section>
    </>;

  }
  function ClaimPage({id}:{id:string}){
    const item=items.find(i=>i.id===id);
    const [index,setIndex]=useState(0),[value,setValue]=useState(''),[answers,setAnswers]=useState<string[]>(['','','']),[questionText,setQuestionText]=useState<string[]>([]),[result,setResult]=useState<any>(null),[passed,setPassed]=useState(false),[freshUnlock,setFreshUnlock]=useState(false),[busy,setBusy]=useState(false);
    useEffect(()=>{let active=true;api.startClaim(id).then(()=>api.getClaimState(id)).then((claim:any)=>{if(!active)return;if(claim.passed){setPassed(true);setResult(claim)}else if(claim.locked)setResult(claim);return api.getQuestions(id)}).then((questions:any)=>{if(active&&questions)setQuestionText(questions)}).catch((error:unknown)=>{if(active)notify(error instanceof Error?error.message:'This claim could not be started.')});return()=>{active=false}},[id]);
    if(!item)return <NotFoundPage/>;
    if(item.reporterId===user?.id)return <section className="panel"><h2>This is your report</h2><p>You don’t need to verify your own listing.</p><Link href={`/item/${id}`} className="btn yellow">View report</Link></section>;
    const locked=result?.locked&&!passed;
    async function answer(){if(!value.trim()||busy)return;const submitted=answers.map((answer,i)=>i===index?value:answer);setAnswers(submitted);setValue('');if(index<2){setIndex(index+1);return;}setBusy(true);try{const response=await api.attemptClaim(id,submitted);setResult(response);if(response.passed){setPassed(true);setFreshUnlock(true);notify('Verification passed. Details unlocked.');}else if(response.locked)notify('This item is locked after three attempts.');else{setIndex(0);setAnswers(['','','']);notify('Not enough answers matched. Nothing private was revealed.');}refresh();}catch(error){notify(error instanceof Error?error.message:'Your answers could not be checked.');}finally{setBusy(false);}}
    async function confirm() {
  try {
    await api.confirmReturn(id);
    refresh();
    setCelebration(true);
    setTimeout(() => setCelebration(false), 1500);
    notify('Return confirmed. One point goes to the finder.');
    setPath('/profile');
  } catch (error) {
    notify(error instanceof Error ? error.message : 'Ask the finder to request handover confirmation first.');
  }
}

    return <>
      <div className="page-head"><div><h1 className="page-title">Prove it’s yours</h1><p>Only the finder knows these details. Your answers are never shown to them.</p></div></div>
      {passed?<section className={`panel ${freshUnlock?'unlock':''}`} style={{maxWidth:760}}><div className="lock-icon" aria-label="Unlocked"><LockKeyhole size={38}/></div><h2 className="page-title">You found your match</h2><p>Verification passed. Finder contact and the handoff location are now available.</p>
        <div className="split" style={{textAlign:'left',marginTop:20}}><div className="panel"><h3>Contact the finder</h3><p>{result?.contact||'Finder contact available by campus email'}</p></div><div className="panel"><h3>Handoff location</h3><p><MapPin size={15}/> {result?.location||item.place}</p><Link href="/map" className="btn outline small">Open campus map</Link></div></div>
        <div className="map-reveal" aria-label={`Campus map with a pin at ${result?.location||item.place}`}><CampusMap items={[{...item,location:result?.location||item.place,type:'Found'}]}/></div>
        <button className="btn yellow" style={{marginTop:22}} onClick={confirm}>I got my item back</button>
      </section>:locked?<section className="panel" style={{maxWidth:650}}><div className="lock-icon"><LockKeyhole size={34}/></div><h2 className="page-title">Locked out for this item</h2><p>Three attempts have been used. No contact details or exact location were revealed. The finder was notified.</p><Link className="btn outline" href="/">Back to browse</Link></section>:<section className="panel" style={{maxWidth:650}}><div style={{display:'flex',justifyContent:'space-between'}}><strong>Question {index+1} of 3</strong><span className="help">{3-(result?.attempts||0)} attempts left</span></div><div className="progress"><span style={{width:`${((index+1)/3)*100}%`}}/></div><div className="question-card"><h2 style={{fontFamily:'var(--font-display)'}}>{questionText[index]||'What detail proves this item is yours?'}</h2><div className="field"><label htmlFor="claim-answer">Your answer</label><input id="claim-answer" value={value} onChange={e=>setValue(e.target.value)} onKeyDown={e=>{if(e.key==='Enter')answer()}} placeholder="Type what you remember" autoFocus/></div></div><p className="help">Answer one question at a time. Two correct answers out of three pass verification.</p>{result&&!result.passed&&<div role="alert" className="notice">That attempt did not pass. Nothing private was revealed. Start another three-question round carefully.</div>}<button className="btn yellow" disabled={!value.trim()||busy} onClick={answer}>{index===2&&busy?'Checking…':index===2?'Check my answers':'Next question'}</button></section>}
    </>;
  }
  function ProfilePage(){
    const [tab,setTab]=useState('My reports'),[name,setName]=useState(user?.name||''),[contact,setContact]=useState(user?.contact||user?.email||''),[saved,setSaved]=useState(false),[pref,setPref]=useState(true),[claimHistory,setClaimHistory]=useState<Record<string,any>>({});
    useEffect(()=>{api.getClaimHistory().then(setClaimHistory)},[revision]);
    if(!user)return <section className="auth-card"><h1 className="page-title">Your campus profile</h1><p>Sign in to manage reports, claims and notification settings.</p><button className="btn yellow" onClick={()=>needAuth('/profile')}>Campus sign in</button></section>;
    const mine=items.filter(i=>i.reporterId===user.id);
    const ranks:[number,string][]=[[0,'Passerby'],[1,'Good Samaritan'],[5,'Campus Guardian'],[15,'Lost-and-Found Legend']];const rank=ranks.filter(r=>(user.points||0)>=r[0])[ranks.filter(r=>(user.points||0)>=r[0]).length-1]||ranks[0];const nextRank=ranks.find(r=>r[0]>(user.points||0));
    const badgeNames=['First return','Quick responder','Perfect recall','Night owl','Library hero','Ten returns'];
    const myClaims=items.filter(i=>claimHistory[i.id]?.passed&&i.reporterId!==user.id);
    return <><section className="profile-banner"><div className="avatar">{user.avatar||'ME'}</div><div style={{flex:1}}><h1 className="page-title" style={{color:'white'}}>{name||user.name}</h1><p>{user.role} · {user.department} · Member since April 2024</p><p><strong>{rank[1]}</strong>{nextRank&&` · ${nextRank[0]-user.points} points to ${nextRank[1]}`}</p><div className="progress" style={{maxWidth:360}}><span style={{width:`${nextRank?Math.min(100,(user.points/Number(nextRank[0]))*100):100}%`}}/></div></div><button className="icon-btn" aria-label="Sign out" onClick={async()=>{await api.logout();setUser(null);refresh();notify('You’re signed out.')}}><LogOut size={17}/></button></section><div className="stat-grid"><div className="stat"><strong>{user.returns||0}</strong><span>Items returned</span></div><div className="stat"><strong>{myClaims.length}</strong><span>Items recovered</span></div><div className="stat"><strong>{mine.filter(i=>!['Returned','Archived'].includes(i.status)).length}</strong><span>Open reports</span></div><div className="stat"><strong>3 days</strong><span>Current streak</span></div></div><section className="panel"><h2 style={{fontFamily:'var(--font-display)',marginTop:0}}>Your badges</h2><div className="item-grid" style={{gridTemplateColumns:'repeat(3,1fr)'}}>{badgeNames.map((b,i)=><div className="question-card" title={i<Math.min(3,user.returns||0)?`${b} earned`:`${b} is still ahead`} key={b} style={{opacity:i<Math.min(3,user.returns||0)?1:.48,margin:0}}><strong>{i<Math.min(3,user.returns||0)?<CheckCircle2 size={16}/>:<LockKeyhole size={16}/>} {b}</strong><p className="help">{i<Math.min(3,user.returns||0)?'Earned for helping campus':'Keep returning items to unlock'}</p></div>)}</div></section><div className="tabs">{['My reports','My claims','History','Settings'].map(t=><button key={t} className={tab===t?'active':''} onClick={()=>setTab(t)}>{t}</button>)}</div>{tab==='My reports'&&<div className="item-grid">{mine.length?mine.map(i=><TagCard key={i.id} item={i}/>):<div className="empty">You haven’t posted a report yet. <Link href="/report">Add one</Link></div>}</div>}{tab==='My claims'&&<div className="item-grid">{myClaims.length?myClaims.map(i=><TagCard key={i.id} item={i}/>):<div className="empty"><h3>No claims yet.</h3><p>Verified items will appear here so you can reopen handoff details.</p><Link className="btn outline" href="/">Browse items</Link></div>}</div>}{tab==='History'&&<div className="content-stack">{items.filter(i=>i.status==='Returned'&&(i.reporterId===user.id)).map(i=><TagCard key={i.id} item={i}/>)}{!items.some(i=>i.status==='Returned'&&i.reporterId===user.id)&&<div className="empty">Your confirmed return history will show here.</div>}</div>}{tab==='Settings'&&<section className="panel" style={{maxWidth:700}}><h2 style={{fontFamily:'var(--font-display)'}}>Profile settings</h2><div className="field"><label htmlFor="displayname">Display name</label><input id="displayname" value={name} onChange={e=>setName(e.target.value)}/></div><div className="field"><label htmlFor="contact">Contact information</label><input id="contact" value={contact} onChange={e=>setContact(e.target.value)}/></div><label style={{display:'flex',gap:10,alignItems:'center',marginBottom:20}}><input type="checkbox" checked={pref} onChange={e=>setPref(e.target.checked)}/> Share contact only after someone passes verification <LockKeyhole size={15}/></label><p className="help">This privacy protection is always on and cannot be turned off.</p><div className="field"><label>Notifications</label><label><input type="checkbox" defaultChecked/> In-app updates</label><label><input type="checkbox"/> Email-ready notices</label></div><div className="field"><label htmlFor="theme-setting">Theme</label><select id="theme-setting" value={theme} onChange={e=>{setTheme(e.target.value);document.documentElement.classList.toggle('dark',e.target.value==='dark');api.setTheme(e.target.value)}}><option value="light">Light</option><option value="dark">Dark</option><option value="system">System</option></select></div><button className="btn yellow" onClick={async()=>{await api.updateCurrentUser({name,contact});setSaved(true);refresh();notify('Settings saved in this browser.')}}>Save settings</button>{saved&&<span role="status" style={{marginLeft:12}}>Saved</span>}<button className="btn outline" style={{marginLeft:8}} onClick={()=>{if(confirm('Delete prototype account data from this browser?')){localStorage.removeItem('where-dit-go-prototype-v1');setPath('/');refresh();setUser(null)}}}>Delete account</button></section>}</>;
  }
  function AlertsPage(){return <><div className="page-head"><div><h1 className="page-title">Your alerts</h1><p>New activity on your reports and saved campus searches.</p></div><button className="btn outline small" onClick={async()=>{await api.markAlertsRead();refresh();}}>Mark all as read</button></div><section className="panel">{alerts.length?alerts.map(a=><div className="notice-row" key={a.id}>{!a.read&&<i className="notice-dot"/>}<div><p>{a.message}</p><small>{a.time}</small></div></div>):<div className="empty"><Bell size={28}/><p>Nothing new. We’ll keep watch.</p></div>}</section></>}
  function MapPage(){const [selected,setSelected]=useState('Security office');const [visible,setVisible]=useState<Item[]>([]);useEffect(()=>{api.getMapItems(user?.id||null).then(setVisible)},[revision,user?.id]);return <><div className="page-head"><div><h1 className="page-title">Around campus</h1><p>Named places for safe handoffs. Private item pins show only to the reporter or verified claimer.</p></div></div><div className="map-layout"><CampusMap items={visible} onSelect={setSelected}/><aside className="panel"><h2 style={{fontFamily:'var(--font-display)',marginTop:0}}>Campus places</h2><div className="map-list">{api.spots.map((spot:string)=><button key={spot} onClick={()=>setSelected(spot)} style={{background:selected===spot?'#fff1bd':''}}><span>{spot}</span><ChevronRight size={15}/></button>)}</div><div className="notice" style={{marginTop:15}}><strong>{selected}</strong><br/>{selected==='Security office'?'A staffed, low-pressure place to leave found items.':'Check opening hours before arranging a handoff.'}</div><p className="help">Pins for other people’s reports remain private until verification.</p></aside></div></>}
  function LeaderboardPage(){const [period,setPeriod]=useState('Weekly');const [people,setPeople]=useState<any[]>([]);useEffect(() => {
  const p = period === 'Weekly' ? 'week' : period === 'Monthly' ? 'month' : 'all-time';
  api.getUsers(p).then(setPeople);
}, [revision, period]);
const sorted=[...people].sort((a,b)=>(b.points||0)-(a.points||0));return <><div className="page-head"><div><h1 className="page-title">Good people, good turns</h1><p>Points come only from returns confirmed by the person who got their item back.</p></div><div className="segmented">{['Weekly','Monthly','All time'].map(t=><button className={period===t?'selected':''} key={t} onClick={()=>setPeriod(t)}>{t}</button>)}</div></div><div className="podium">{[sorted[1],sorted[0],sorted[2]].filter(Boolean).map((p,i)=><div className="podium-person" key={p.id}><div className="avatar" style={{margin:'auto'}}>{p.avatar}</div><strong>{p.name.split(' ')[0]}</strong><div className="count-note">{p.points} confirmed points</div><div className="podium-block">{i===1?'1':i===0?'2':'3'}</div></div>)}</div><section className="panel"><div className="rank-row" style={{fontSize:12,color:'var(--muted)',fontWeight:700}}><span>RANK</span><span>HELPER</span><span>RANK TITLE</span><span>RETURNS</span></div>{sorted.map((p,i)=><div className="rank-row" key={p.id}><strong>#{i+1}</strong><div style={{display:'flex',gap:10,alignItems:'center'}}><span className="avatar" style={{width:34,height:34,fontSize:11}}>{p.avatar}</span>{p.name}</div><span>{p.points>=15?'Lost-and-Found Legend':p.points>=5?'Campus Guardian':p.points>=1?'Good Samaritan':'Passerby'}</span><strong>{p.returns}</strong></div>)}</section></>}
  function AdminPage(){const [flags,setFlags]=useState<any[]>([]);useEffect(()=>{api.getFlags().then(setFlags)},[revision]);return <><div className="page-head"><div><h1 className="page-title">Campus desk</h1><p>Prototype administration view for flagged reports and safety follow-up.</p></div><span className="stamp">Desk view</span></div><div className="stat-grid"><div className="stat"><strong>{flags.length}</strong><span>Open flags</span></div><div className="stat"><strong>{items.filter(i=>i.status==='Archived').length}</strong><span>Archived reports</span></div><div className="stat"><strong>0</strong><span>Lockouts today</span></div><div className="stat"><strong>{items.filter(i=>Date.now()-new Date(i.date).getTime()>60*86400000&&i.status!=='Returned').length}</strong><span>Expiring soon</span></div></div><div className="panel"><h2 style={{fontFamily:'var(--font-display)'}}>Flagged reports</h2>{flags.length?flags.map(f=><div className="notice-row" key={f.id}><Flag size={17}/><div><strong>{items.find(i=>i.id===f.itemId)?.title||f.itemId}</strong><p>{f.reason}</p><small>{f.time}</small><button className="btn outline small" style={{marginTop:8}} onClick={()=>{api.updateItem(f.itemId,{status:'Archived'}).then(()=>{refresh();notify('Flagged item archived.')})}}>Archive listing</button></div></div>):<div className="empty"><ShieldCheck size={28}/><p>No flagged reports. The desk is clear.</p></div>}</div><p className="help" style={{marginTop:14}}>This prototype does not provide a real admin permission boundary.</p></>}
  function Routed(){
    const [matched,params]=useRoute('/item/:id');const [claimMatched,claimParams]=useRoute('/claim/:id');
    return <Shell><Switch><Route path="/" component={HomePage}/><Route path="/auth">{() => <AuthPage />}</Route><Route path="/report">{()=>{if(!user){sessionStorage.setItem('after-login','/report');return <AuthPage/>}return <ReportPage/>}}</Route>
<Route path="/item/:id">{()=>matched?<ItemPage id={params?.id||''}/>:<NotFoundPage/>}</Route><Route path="/claim/:id">{()=>{if(!user){sessionStorage.setItem('after-login',path);return <AuthPage/>}return claimMatched?<ClaimPage id={claimParams?.id||''}/>:<NotFoundPage/>}}</Route><Route path="/profile" component={ProfilePage}/><Route path="/map" component={MapPage}/><Route path="/alerts" component={AlertsPage}/><Route path="/leaderboard" component={LeaderboardPage}/><Route path="/admin">{()=>user?.isAdmin?<AdminPage/>:<section className="panel"><h1 className="page-title">Campus desk access</h1><p>This prototype view is reserved for the desk team.</p></section>}</Route><Route component={NotFoundPage}/></Switch></Shell>;
  }
  return <Routed/>;
}

export default App;
