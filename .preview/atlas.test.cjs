const assert = require('node:assert/strict');
const test = require('node:test');
const { checkCommand } = require('./atlas.cjs');

test('MongoDB preview denies mutations and unknown commands before transmission', () => {
  for (const name of ['insert','update','delete','create','createIndexes','drop','dropDatabase','bulkWrite',
    'findAndModify','renameCollection','collMod','commitTransaction','mapReduce','unknown']) {
    assert.throws(() => checkCommand('test', { [name]: 'users' }));
  }
  assert.throws(() => checkCommand('another', { find: 'users' }));
  for (const name of ['$out','$merge']) {
    assert.throws(() => checkCommand('test', {aggregate:'users',pipeline:[{[name]:'other'}]}));
    assert.throws(() => checkCommand('test', {aggregate:'users',pipeline:[{$facet:{nested:[{[name]:'other'}]}}]}));
  }
  checkCommand('test', { find:'users' });
  checkCommand('test', { aggregate:'users',pipeline:[{$match:{role:'student'}},{$count:'total'}] });
});
