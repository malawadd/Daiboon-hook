// Snapshot data can be shared by every reader of the same local edition.
export function cacheAtlasReads(service,{maxBytes=32*1024*1024,maxEntries=512}={}){
  const cache=new Map();
  let bytes=0;
  let chooser;
  return {...service,
    async read(params){
      // Overlapping page loads share the edition menu. The Operations view
      // and reads through the current-edition alias still fetch live state.
      if(params.size===2&&params.get('view')==='editions'&&params.get('atlas')==='1'){
        if(chooser&&chooser.expires>performance.now())return chooser.result;
        const entry={expires:Infinity};
        entry.result=Promise.resolve().then(()=>service.read(params)).then(result=>{
          entry.expires=performance.now()+250;
          return result;
        },error=>{
          if(chooser===entry)chooser=undefined;
          throw error;
        });
        chooser=entry;
        return entry.result;
      }
      if(!params.get('snapshot')||['operations','overview'].includes(params.get('view')))return service.read(params);
      const query=new URLSearchParams(params);query.sort();
      const key=query.toString();
      const saved=cache.get(key);
      if(saved){cache.delete(key);cache.set(key,saved);return saved.result;}
      const result=await service.read(params);
      if(!result?.edition||!['draft','published'].includes(result.edition.status))return result;
      const size=Buffer.byteLength(JSON.stringify(result));
      if(size>maxBytes || cache.has(key))return result;
      while(cache.size>=maxEntries||bytes+size>maxBytes){
        const [old,value]=cache.entries().next().value;bytes-=value.size;cache.delete(old);
      }
      cache.set(key,{result,size});bytes+=size;
      return result;
    },
    async command(input){
      chooser=undefined;
      try{
        const result=await service.command(input);
        if(input.action==='publish'){bytes=0;cache.clear();}
        return result;
      }finally{chooser=undefined;}
    },
  };
}
