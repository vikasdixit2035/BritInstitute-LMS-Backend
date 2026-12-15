// Run the existing Express export only. Never import the source DB configuration or start jobs.
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const net = require('node:net');
const {local,dir,name} = require('./original-db.cjs');
const root = path.resolve(__dirname,'..');
const host = '127.0.0.1';
const port = 5001;
process.umask(0o077);
async function run(){
  if(process.env.NODE_ENV==='production') throw Error();
  const report=JSON.parse(fs.readFileSync(path.join(dir,'verified-copy.json')));
  if(!report.users?.local || !report.batches?.local)throw Error();
  for(const k of Object.keys(process.env)) if(!['PATH','HOME','LANG','TZ','TMPDIR'].includes(k))delete process.env[k];
  const work=fs.mkdtempSync(path.join(dir,'runtime-'));
  process.chdir(work);
  process.on('exit',()=>{try{fs.rmdirSync(work)}catch{}});
  const {uri,client}=local();
  await client.close();
  Object.assign(process.env,{NODE_ENV:'test',MONGO_URI:uri,JWT_SECRET:require('node:crypto').randomUUID(),
    FRONTEND_URL:'http://localhost:5173',AI_ASSISTANT_ENABLED:'false'});
  const offline=()=>{throw Error('External operations disabled locally')};
  global.fetch=async()=>offline();
  for(const mod of [http,require('node:https')])mod.get=mod.request=offline;
  const connect=net.Socket.prototype.connect;
  net.Socket.prototype.connect=function(...args){
    const address=Array.isArray(args[0]) ? args[0][0] : net._normalizeArgs(args)[0];
    if(address.host!==host || Number(address.port)!==27028) return offline();
    return connect.apply(this,args);
  };
  const mongoose=require('mongoose');
  mongoose.set('autoIndex',false);
  mongoose.set('autoCreate',false);
  const {app}=require(path.join(root,'dist/app'));
  await mongoose.connect(uri,{directConnection:true,serverSelectionTimeoutMS:5000});
  if(mongoose.connection.name!==name || !(await mongoose.connection.db.collection('users').findOne(
    {role:'superadmin',isActive:true,password:{$exists:true}},{projection:{_id:1}}))) throw Error();
  const server=http.createServer((req,res)=>{
    if(!['localhost:5001','127.0.0.1:5001'].includes(req.headers.host)||
       (req.headers.origin&&!['http://localhost:5173','http://127.0.0.1:5173'].includes(req.headers.origin))||
       req.headers['sec-fetch-site']==='cross-site'){
      res.writeHead(403);return res.end();
    }
    res.setHeader('Cache-Control','no-store');
    if(req.url==='/local-status'){
      res.setHeader('Content-Type','application/json');
      return res.end(JSON.stringify({mode:'original-local',connected:mongoose.connection.readyState===1}));
    }
    if(/^\/api\/(zoom\/|auth\/(test-email|forgot-password|reset-password)|ai-assistant\/ask)/i.test(req.url)){
      res.writeHead(503,{'Content-Type':'application/json'});
      return res.end(JSON.stringify({message:'External operations disabled on this local copy.'}));
    }
    app(req,res);
  });
  await new Promise((resolve,reject)=>server.once('error',reject).listen(port,host,resolve));
  for(const signal of ['SIGINT','SIGTERM'])process.once(signal,async()=>{
    server.close();await mongoose.disconnect();process.exit(0);
  });
  console.log('Original local LMS ready on 127.0.0.1:5001');
}
run().catch(e=>{console.error('Local startup failed',e.name,e.code);process.exit(1)});
