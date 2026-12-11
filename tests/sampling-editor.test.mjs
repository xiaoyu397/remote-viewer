import test from 'node:test';
import assert from 'node:assert/strict';
import {samplingState} from '../sampling-editor.js';
test('ordered mutually exclusive selection',()=>{
 const s=samplingState([{frame:0,role:'context',order:1},{frame:5,role:'target'},{frame:10,role:'future',order:2}]);
 assert.deepEqual(s.indices(),{context_indices:[0,10],target_indices:[5]});
 s.assign(1,'context');s.move(1,-1);s.assign(0,'target');
 assert.deepEqual(s.indices(),{context_indices:[5,10],target_indices:[0]});
 assert.deepEqual(s.roles(),[2,1,1]);
 s.clear();assert.deepEqual(s.indices(),{context_indices:[],target_indices:[]});
});
