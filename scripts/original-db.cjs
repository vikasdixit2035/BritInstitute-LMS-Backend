const fs = require('node:fs');
const path = require('node:path');
const { MongoClient } = require('mongodb');
const dir = path.join(require('node:os').homedir(), '.local/share/brit-lms-local');
const file = path.join(dir, 'local-db-credentials.json');
const name = 'brit_local_original';
function local() {
  if (fs.statSync(file).mode & 0o077) throw Error('Private credentials required');
  const { appUri, dbName } = JSON.parse(fs.readFileSync(file));
  const client = new MongoClient(appUri, {directConnection:true,serverSelectionTimeoutMS:3500});
  const {hosts,credentials} = client.options;
  if (dbName !== name || client.db().databaseName !== name || !credentials?.password ||
      hosts.length !== 1 || hosts[0].host !== '127.0.0.1' || hosts[0].port !== 27028)
    throw Error('Expected authenticated local database');
  return {client, uri:appUri};
}
module.exports = {local, dir, name};
