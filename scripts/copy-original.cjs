// One-shot only. The remote handle is used exclusively for metadata, counts and reads.
const fs = require('node:fs');
const path = require('node:path');
const { MongoClient } = require('mongodb');
const {local,dir} = require('./original-db.cjs');
const skip = new Set(['usersessions','recordingplaybacksessions','sessionemailquotas']);
const remove = new Set(['password2','passwordReset','resetPasswordToken','resetPasswordExpires',
  'refreshToken','accessToken','resetToken','apiKey','secret','tokenHash','zoomStartUrl',
  'zoomAttendanceLeaseToken','zoomAttendanceLeaseUntil','registrationLeaseUntil','registrationToken',
  'emailPayload','emailNextAttemptAt','emailLockedUntil','emailLockToken','emailLastError']);
function clean(row, name) {
  for (const key of remove) delete row[key];
  if(name==='zoomregistrations') delete row.joinUrl;
  if(Array.isArray(row.emailNotifications)) {
    row.emailNotifications = row.emailNotifications.filter(e=>['sent','skipped','failed'].includes(e.state));
    for(const e of row.emailNotifications) for(const k of ['payload','lockToken','lockedUntil','nextAttemptAt','lastError']) delete e[k];
  }
}
async function run(){
  const {client} = local();
  const src = new MongoClient(require('dotenv').parse(fs.readFileSync(path.join(__dirname,'../.env'))).MONGO_URI,
    {retryWrites:false,serverSelectionTimeoutMS:15000});
  const from=src.db(), to=client.db();
  try {
    if(from.databaseName!=='test'||src.options.hosts.some(h=>['localhost','127.0.0.1'].includes(h.host))) throw Error();
    if((await to.listCollections().toArray()).length) throw Error('Destination not empty');
    const cols=await from.listCollections().toArray();
    if(cols.length!==36 || cols.some(c=>c.type!=='collection'||Object.keys(c.options).length)) throw Error('Source changed');
    const results={};
    const queue=cols.slice();
    async function copy(){
      while(queue.length){
        const {name}=queue.shift();
        const r=from.collection(name);
        const [count,indexes]=await Promise.all([r.countDocuments(),r.listIndexes().toArray()]);
        const w=await to.createCollection(name);
        const specs=indexes.filter(i=>i.name!=='_id_').map(({v,ns,background,...i})=>i);
        if(specs.length) await w.createIndexes(specs);
        let inserted=0;
        if(!skip.has(name)){
          const projection=name==='users'?{name:1,username:1,password:1,role:1,email:1,phone:1,enrolledCourse:1,isActive:1,deactivatedAt:1,createdAt:1,updatedAt:1,__v:1}:{};
          const cursor=r.find({}, {projection,promoteValues:false,bsonRegExp:true,batchSize:400});
          let rows=[];
          for await(const row of cursor){
            clean(row,name);
            if(name==='users'&&!/^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/.test(row.password)) delete row.password;
            rows.push(row);
            if(rows.length===400){inserted+=(await w.insertMany(rows)).insertedCount;rows=[];}
          }
          if(rows.length)inserted+=(await w.insertMany(rows)).insertedCount;
        }
        const actual=await w.countDocuments();
        if(actual!==inserted || actual!==(skip.has(name)?0:count) || (await w.indexes()).length!==indexes.length) throw Error('Mismatch');
        results[name]={source:count,local:actual,indexes:indexes.length};
        console.log(name,count,actual,indexes.length);
      }
    }
    await Promise.all([copy(),copy(),copy()]);
    const admins=await from.collection('users').find({role:'superadmin',isActive:true},{projection:{username:1,password:1}}).toArray();
    if(!admins.length)throw Error();
    for(const a of admins){
      const user=await to.collection('users').findOne({_id:a._id,role:'superadmin',isActive:true});
      if(!user?.password||user.username!==a.username||user.password!==a.password)throw Error();
    }
    console.log('Verified active Super Admin login hashes',admins.length,'all local hashes',await to.collection('users').countDocuments({password:{$exists:true}}));
    fs.writeFileSync(path.join(dir,'verified-copy.json'),JSON.stringify(results,null,2),{mode:0o600});
  } finally {await Promise.all([src.close(),client.close()]);}
}
run().catch(e=>{console.error('Copy stopped',e.name,e.code,e.codeName);process.exitCode=1});
