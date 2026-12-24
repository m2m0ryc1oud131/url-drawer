// The extension's session storage carries requests between Chromium's two workers.
// File handles and vault secrets stay in the page that has permission to use them.
const requestPrefix = 'drawer-private-request:';
const pulsePrefix = 'drawer-private-lease:';
export const archiveLockName = 'url-drawer-archive-library';
const leaseTimeout = 25000;

const session = () => chrome.storage.session;
const aborted = signal => signal?.reason || new DOMException('작업을 취소했어요.', 'AbortError');

async function exchange(action, data, {signal, work, timeout = work ? 300000 : 15000} = {}) {
  signal?.throwIfAborted();
  const id = crypto.randomUUID(), key = requestPrefix + id, pulse = pulsePrefix + id;
  let receive, onAbort, listener, timer, heartbeat;
  try {
    receive = new Promise((resolve,reject)=>{
      listener = (changes,area) => {
        const answer = area === 'session' && changes[key]?.newValue;
        if (answer?.phase === 'reply') {
          if (answer.error) reject(Object.assign(new Error(answer.error), { name: answer.errorName || 'Error' }));
          else resolve(answer.value);
        }
      };
      onAbort = () => reject(aborted(signal));
      chrome.storage.onChanged.addListener(listener);
      signal?.addEventListener('abort',onAbort,{once:true});
      timer = setTimeout(()=>reject(new Error(work ? '일반 보관 폴더의 작업이 오래 걸리고 있어요. 잠시 뒤 다시 시도하세요.' :
        '일반 서랍에서 응답을 받지 못했어요. 잠시 뒤 다시 시도하세요.')),timeout);
    });
    receive.catch(()=>{});
    await session().set({[key]:{phase:'request',action,data,createdAt:Date.now()}});
    if (work) heartbeat = setInterval(()=>void session().set({[pulse]:Date.now()}).catch(()=>{}),5000);
    const value = await receive;
    signal?.throwIfAborted();
    return work ? await work() : value;
  } finally {
    clearTimeout(timer);
    clearInterval(heartbeat);
    if (listener) chrome.storage.onChanged.removeListener(listener);
    signal?.removeEventListener('abort',onAbort);
    await session().remove(work ? [key,pulse] : key).catch(()=>{});
  }
}

export const requestRegularDrawer = (action, data, options) => exchange(action,data,options);
export const withRegularArchiveLock = (work,signal) => exchange('archiveLock',null,{work,signal});

export function acceptPrivateDrawerRequests(process) {
  const leases = new Map();
  const reply = async (key,value,error) => {
    const current = (await session().get(key))[key];
    if (current?.phase === 'request') await session().set({[key]:{phase:'reply',value,error:error?.message,errorName:error?.name}});
  };
  function coordinate(key,id) {
    const controller = new AbortController();
    let timer, release;
    const disposed = new Promise(resolve=>{release=resolve;});
    const stop = () => { clearTimeout(timer);controller.abort();release(); };
    const renew = () => { clearTimeout(timer);timer=setTimeout(stop,leaseTimeout); };
    leases.set(id,{renew,stop});
    renew();
    void navigator.locks.request(archiveLockName,{signal:controller.signal},async()=>{
      controller.signal.throwIfAborted();
      await reply(key,true);
      await disposed;
    }).catch(error=>{
      if (!controller.signal.aborted) return reply(key,null,error);
    }).finally(()=>{
      stop();
      leases.delete(id);
    }).catch(()=>{});
  }
  chrome.storage.onChanged.addListener((changes,area)=>{
    if (area !== 'session') return;
    for (const [key,{oldValue,newValue}] of Object.entries(changes)) {
      if (key.startsWith(pulsePrefix)) {
        if (newValue) leases.get(key.slice(pulsePrefix.length))?.renew();
        continue;
      }
      if (!key.startsWith(requestPrefix)) continue;
      const id = key.slice(requestPrefix.length);
      if (!newValue) { leases.get(id)?.stop();continue; }
      if (oldValue || newValue.phase !== 'request' || Date.now()-newValue.createdAt > 15000) continue;
      if (newValue.action === 'archiveLock') { coordinate(key,id);continue; }
      void Promise.resolve().then(()=>process(newValue.action,newValue.data))
        .then(value=>reply(key,value),error=>reply(key,null,error)).catch(()=>{});
    }
  });
}
