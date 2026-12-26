// The parent kills this process after the simulated browser applies a click
// and before the coordinator receives its result. No live Chrome import.
import {FakeChrome,origin} from './fake.mjs';
import {host} from './harness.mjs';
if(!process.send)throw new Error('TEST_PARENT_REQUIRED');
process.once('message',async box=>{
  const c=new FakeChrome();
  const server=await host(box,c);
  process.on('disconnect',()=>server.stop());
  process.send({event:'ready',relayPid:server.relayPid});
  process.on('message',msg=>{
    if(msg.event==='approve'){
      server.core.grant(msg.session,'write',origin,'崩溃测试');
      const gate=c.pauseOnce((name,p)=>name==='Runtime.evaluate'&&p.expression.includes(')("click",'));
      gate.waiting.then(()=>process.send({event:'applied',count:c.get('one').count}));
      process.send({event:'approved'});
    }
  });
});
