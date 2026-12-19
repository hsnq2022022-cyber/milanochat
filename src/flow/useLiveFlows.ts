import {useEffect,useState} from "react";
import {invokeService} from "./useFlowActivation.ts";

/**
 * Real live state of each local flow, from the read-only `live_status` customer action
 * (own account only). `undefined` = unknown (not loaded / failed): callers fall back to
 * the local value and never claim a state the server did not confirm.
 */
const MAX_FLOWS=20;
export function useLiveFlows(accountId:string|null,flowIds:string[],refreshToken:unknown):Record<string,boolean>{
 const [live,setLive]=useState<Record<string,boolean>>({});
 const key=flowIds.slice(0,MAX_FLOWS).join("|");
 useEffect(()=>{
  if(!accountId||!key){setLive({});return;}
  let cancelled=false;
  void Promise.all(key.split("|").map(async id=>{
   try{
    const r=await invokeService<{ok?:boolean;error?:string;active?:boolean}>({action:"live_status",accountId,flowKey:id});
    return [id,r.active===true] as const;
   }catch{return null;}
  })).then(rows=>{
   if(cancelled)return;
   const next:Record<string,boolean>={};
   for(const row of rows)if(row)next[row[0]]=row[1];
   setLive(next);
  });
  return()=>{cancelled=true;};
 },[accountId,key,refreshToken]);
 return live;
}
