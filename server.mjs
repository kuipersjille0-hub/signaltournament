import { createServer } from 'node:http';
import { createReadStream, mkdirSync } from 'node:fs';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const root = dirname(fileURLToPath(import.meta.url));
const dataDir = process.env.DATA_DIR || join(root, 'data'); mkdirSync(dataDir, { recursive: true });
const db = new DatabaseSync(join(dataDir, 'tournament.sqlite'));
db.exec(`PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS registrations(id TEXT PRIMARY KEY, minecraft TEXT NOT NULL COLLATE NOCASE UNIQUE, discord TEXT NOT NULL, youtube TEXT, participation TEXT NOT NULL CHECK(participation IN ('solo','team')), accepted_rules INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS scores(id INTEGER PRIMARY KEY AUTOINCREMENT, player TEXT NOT NULL COLLATE NOCASE, team TEXT NOT NULL DEFAULT '', points INTEGER NOT NULL, challenge TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS challenges(id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL, rules TEXT NOT NULL, difficulty TEXT NOT NULL, points INTEGER NOT NULL, status TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS rules(id INTEGER PRIMARY KEY, text TEXT NOT NULL);`);
const defaults = [
 ['parkour','Parkour','Race through a precision platform course.','No shortcuts, pearls or outside boosts.','Medium',100,'Planned'],['spleef','Spleef','Break blocks beneath your opponents.','Stay within the arena; last player standing wins.','Medium',120,'Planned'],['boat-racing','Boat Racing','Race the marked water course.','Stay on course; first across the finish wins.','Easy',100,'Planned'],['dropper','Dropper','Fall through the opening and land safely.','No movement effects or teleports.','Hard',150,'Planned'],['build-battle','Build Battle','Create a build for the announced theme.','Build only in your assigned plot; no copied schematics.','Medium',150,'Planned'],['pvp','PvP','Compete in an organizer-started duel.','No macros, exploits or outside assistance.','Hard',200,'Planned'],['archery','Archery','Hit targets for accuracy points.','Use the provided bow and arrows only.','Easy',100,'Planned'],['treasure-hunt','Treasure Hunt','Find the hidden tournament treasure.','No x-ray, external maps or breaking protected blocks.','Medium',125,'Planned'],['trivia','Trivia','Answer tournament questions in chat.','One answer per question; no outside help.','Easy',75,'Planned'],['reaction-test','Reaction Test','Respond first to the signal.','No automated input.','Easy',75,'Planned'],['memory','Memory Challenge','Recall the shown sequence.','No external notes or assistance.','Medium',100,'Planned'],['chess','Chess','Play a standard chess match.','Standard legal moves; win or draw recognized.','Hard',150,'Planned'],['checkers','Checkers','Play standard checkers.','Mandatory captures; kings move both ways.','Medium',125,'Planned'],['connect-4','Connect 4','Connect four pieces in a row.','Gravity applies; valid columns only.','Easy',100,'Planned']
];
const addChallenge = db.prepare('INSERT OR IGNORE INTO challenges VALUES(?,?,?,?,?,?,?)'); for(const row of defaults)addChallenge.run(...row);
const challengeRows=()=>db.prepare('SELECT * FROM challenges ORDER BY name').all();
const adminSecret=process.env.ADMIN_PASSWORD;
const tokens=new Map();
const json=(res,status,data)=>{res.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'no-store'});res.end(JSON.stringify(data));};
async function body(req){let s='';for await(const c of req){s+=c;if(s.length>32768)throw Error('Request too large');}return JSON.parse(s||'{}');}
function authenticated(req){const token=(req.headers.authorization||'').replace(/^Bearer\s+/i,'');return !!token&&tokens.has(token)&&tokens.get(token)>Date.now();}
function requireAdmin(req,res){if(!authenticated(req)){json(res,401,{error:'Admin login required'});return false;}return true;}
function safeEqual(a,b){const x=Buffer.from(String(a)),y=Buffer.from(String(b));return x.length===y.length&&timingSafeEqual(x,y);}
const app=createServer(async(req,res)=>{
  const url=new URL(req.url,'http://localhost');
  try{
    if(req.method==='GET'&&url.pathname==='/api/health')return json(res,200,{ok:true,pluginConnected:false,note:'Website service is online. Plugin synchronization has not been configured.'});
    if(req.method==='GET'&&url.pathname==='/api/challenges')return json(res,200,challengeRows());
    if(req.method==='GET'&&url.pathname==='/api/leaderboard'){const rows=db.prepare(`SELECT player, MAX(team) team, SUM(points) points, COUNT(*) wins FROM scores GROUP BY player ORDER BY points DESC, player LIMIT 100`).all();return json(res,200,rows);}
    if(req.method==='POST'&&url.pathname==='/api/register'){
      const b=await body(req);const username=String(b.minecraft||'').trim(),discord=String(b.discord||'').trim(),youtube=String(b.youtube||'').trim(),participation=String(b.participation||'');
      if(!/^[A-Za-z0-9_]{3,16}$/.test(username))return json(res,400,{error:'Minecraft username must be 3–16 letters, numbers or underscores.'});
      if(discord.length<2||discord.length>80)return json(res,400,{error:'Enter a valid Discord username.'});
      if(youtube.length>200)return json(res,400,{error:'YouTube link is too long.'});
      if(!['solo','team'].includes(participation)||b.acceptedRules!==true)return json(res,400,{error:'Choose solo or team and accept the rules.'});
      const id=randomBytes(16).toString('hex');try{db.prepare('INSERT INTO registrations(id,minecraft,discord,youtube,participation,accepted_rules) VALUES(?,?,?,?,?,1)').run(id,username,discord,youtube,participation);}catch(e){if(String(e).includes('UNIQUE'))return json(res,409,{error:'That Minecraft account is already registered.'});throw e;}
      return json(res,201,{ok:true,status:'pending',message:'Registration received. An organizer must approve it.'});
    }
    if(req.method==='POST'&&url.pathname==='/api/admin/login'){
      if(!adminSecret)return json(res,503,{error:'Set ADMIN_PASSWORD on the server before enabling admin access.'});const b=await body(req);if(!safeEqual(b.password||'',adminSecret))return json(res,401,{error:'Invalid password'});const token=randomBytes(32).toString('hex');tokens.set(token,Date.now()+8*60*60*1000);return json(res,200,{token});
    }
    if(url.pathname.startsWith('/api/admin/')){
      if(!requireAdmin(req,res))return;
      if(req.method==='GET'&&url.pathname==='/api/admin/registrations')return json(res,200,db.prepare('SELECT id,minecraft,discord,youtube,participation,status,created_at FROM registrations ORDER BY created_at DESC').all());
      if(req.method==='POST'&&url.pathname==='/api/admin/registration'){const b=await body(req);if(!['approved','rejected','pending'].includes(b.status))return json(res,400,{error:'Invalid status'});const q=db.prepare('UPDATE registrations SET status=? WHERE id=?');q.run(b.status,String(b.id));return json(res,200,{ok:true,changed:q.changes});}
      if(req.method==='DELETE'&&url.pathname==='/api/admin/registration'){const b=await body(req);db.prepare('DELETE FROM registrations WHERE id=?').run(String(b.id));return json(res,200,{ok:true});}
      if(req.method==='POST'&&url.pathname==='/api/admin/score'){const b=await body(req);if(!/^[A-Za-z0-9_]{3,16}$/.test(String(b.player||''))||!Number.isInteger(b.points)||Math.abs(b.points)>100000)return json(res,400,{error:'Invalid player or score'});db.prepare('INSERT INTO scores(player,team,points,challenge) VALUES(?,?,?,?)').run(b.player,String(b.team||'').slice(0,40),b.points,String(b.challenge||'manual').slice(0,60));return json(res,201,{ok:true});}
      if(req.method==='PUT'&&url.pathname==='/api/admin/challenge'){const b=await body(req);if(!/^[a-z0-9-]{2,40}$/.test(String(b.id||''))||!Number.isInteger(b.points)||b.points<0||b.points>10000)return json(res,400,{error:'Invalid challenge'});db.prepare(`INSERT INTO challenges VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,description=excluded.description,rules=excluded.rules,difficulty=excluded.difficulty,points=excluded.points,status=excluded.status`).run(b.id,String(b.name||'').slice(0,80),String(b.description||'').slice(0,500),String(b.rules||'').slice(0,1000),String(b.difficulty||'Medium').slice(0,20),b.points,String(b.status||'Planned').slice(0,30));return json(res,200,{ok:true});}
      if(req.method==='GET'&&url.pathname==='/api/admin/status')return json(res,200,{registrations:db.prepare('SELECT COUNT(*) count FROM registrations').get().count,approved:db.prepare("SELECT COUNT(*) count FROM registrations WHERE status='approved'").get().count,pluginConnected:false});
      return json(res,404,{error:'Unknown admin endpoint'});
    }
    const relative=normalize(decodeURIComponent(url.pathname==='/ '||url.pathname==='/'?'/index.html':url.pathname)).replace(/^([/\\]|\.\.(?:[/\\]|$))+/, '');const file=join(root,'public',relative);if(!file.startsWith(join(root,'public')))return json(res,403,{error:'Forbidden'});
    const types={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8','.svg':'image/svg+xml'};res.writeHead(200,{'content-type':types[extname(file)]||'application/octet-stream'});createReadStream(file).on('error',()=>{res.writeHead(404);res.end('Not found')}).pipe(res);
  }catch(e){json(res,400,{error:e.message||'Request failed'});}
});
const port=Number(process.env.PORT||4173);app.listen(port,'0.0.0.0',()=>console.log(`1B Tournament website listening on ${port}`));
