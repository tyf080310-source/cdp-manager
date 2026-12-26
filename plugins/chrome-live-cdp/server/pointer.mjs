// Coordinates are visible, hit-tested CSS points from the isolated page world.
const actions = new Set(['hover','mouse_click','double_click','right_click','drag','scroll']);
const coord = n => Number.isFinite(n) && n >= 0 && n <= 0x7fffffff;
function point(value) {
  const {x,y} = value ?? {};
  if (!coord(x) || !coord(y)) throw new Error('INVALID_POINTER_POINT');
  return {x,y};
}

export async function pointer(send,action,from,to,args,guard) {
  if (!actions.has(action) || typeof send !== 'function' || typeof guard !== 'function')
    throw new Error('INVALID_POINTER_ACTION');
  const start = point(from);
  const end = action === 'drag' ? point(to) : start;
  const distance = Math.hypot(end.x-start.x,end.y-start.y);
  if (action === 'drag' && !distance) throw new Error('EMPTY_DRAG');
  let deltaX, deltaY;
  if (action === 'scroll') {
    ({dx:deltaX=0,dy:deltaY=0} = args ?? {});
    if (![deltaX,deltaY].every(n => Number.isInteger(n) && Math.abs(n) <= 4000)
        || (!deltaX && !deltaY)) throw new Error('INVALID_SCROLL_DELTA');
  }
  const verify = async () => {
    const result = await guard();
    if (result === false || result?.error || result?.ok === false) throw new Error('STALE_SNAPSHOT');
  };
  const emit = (type,at,button,buttons,extra) =>
    send('Input.dispatchMouseEvent',{type,x:at.x,y:at.y,button,buttons,...extra});

  if (action === 'hover') await verify();
  await emit('mouseMoved',start,'none',0);
  if (action === 'scroll') {
    await verify();
    await emit('mouseWheel',start,'none',0,{deltaX,deltaY});
  } else if (action !== 'hover') {
    const button = action === 'right_click' ? 'right' : 'left';
    const mask = button === 'right' ? 2 : 1;
    const repeats = action === 'double_click' ? 2 : 1;
    for (let clickCount=1; clickCount<=repeats; clickCount++) {
      // Hover or the first click can change the target. Never press on stale geometry.
      await verify();
      let last = start;
      try {
        await emit('mousePressed',start,button,mask,{clickCount});
        if (action === 'drag') {
          // A short continuous in-page pointer path. No native drag data or OS drop.
          const steps = Math.max(2,Math.min(12,Math.ceil(distance/24)));
          for (let i=1; i<=steps; i++) {
            const next = i === steps ? end : {
              x:start.x+(end.x-start.x)*i/steps, y:start.y+(end.y-start.y)*i/steps
            };
            await emit('mouseMoved',next,button,mask);
            last = next;
          }
        }
        await emit('mouseReleased',last,button,0,{clickCount});
      } catch (cause) {
        // A failed acknowledgment does not establish whether Chrome applied the event.
        // Never repeat a press. Attempt a neutral release at the last confirmed point.
        try { await emit('mouseReleased',last,button,0,{clickCount:0}); }
        catch { throw new Error('POINTER_RELEASE_UNCONFIRMED',{cause}); }
        throw cause;
      }
    }
  }
  return {dispatched:action};
}
