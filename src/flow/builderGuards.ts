/**
 * Pure UI guards and messages shared by the Builder and the cloud-draft panel.
 * No React, no storage, no network: unit-testable with `node --test`.
 */
import type { DraftComparison, SaveResult } from "./cloudDraft.ts";

export const MAX_LOCAL_FLOWS=30;
export const MAX_FLOW_NODES=100;

type Text={ar:string;en:string};
const pick=(t:Text,en:boolean)=>en?t.en:t.ar;

/* ---- Adding nodes: ONE guard for the palette and the Ctrl+V / Ctrl+D shortcuts ---- */
export type AddBlock="max_nodes"|"single_trigger";
export const ADD_BLOCK_TEXT:Record<AddBlock,Text>={
  max_nodes:{ar:"الحد الأقصى 100 خطوة.",en:"Maximum 100 steps."},
  single_trigger:{ar:"توجد بداية واحدة بالفعل.",en:"There is already one start step."},
};
/** Why a node of `kind` cannot be added to `nodes` right now (null = allowed). */
export function addNodeBlock(nodes:ReadonlyArray<{data:{kind:string}}>,kind:string):AddBlock|null{
  if(nodes.length>=MAX_FLOW_NODES)return "max_nodes";
  if(kind==="trigger"&&nodes.some(n=>n.data.kind==="trigger"))return "single_trigger";
  return null;
}
export const addBlockText=(b:AddBlock,en:boolean)=>pick(ADD_BLOCK_TEXT[b],en);

/* ---- Duplicating a local flow ---- */
export const DUPLICATE_LIMIT_TEXT:Text={
  ar:"تعذّر نسخ التدفق: وصلت إلى الحد الأقصى للتدفقات ("+MAX_LOCAL_FLOWS+").",
  en:"Cannot duplicate: flow limit reached ("+MAX_LOCAL_FLOWS+").",
};
export const DUPLICATE_OK_TEXT:Text={ar:"تم إنشاء نسخة مستقلة من التدفق.",en:"Created an independent copy of the flow."};

/* ---- Cloud drafts ---- */
export const RESTORE_LIMIT_TEXT:Text={
  ar:"وصلت إلى الحد الأقصى للتدفقات ("+MAX_LOCAL_FLOWS+")؛ احذف تدفقًا محليًا ثم أعد المحاولة.",
  en:"Flow limit reached ("+MAX_LOCAL_FLOWS+"); delete a local flow and try again.",
};
const SAVE_FAILURE:Record<"not_provisioned"|"permission_denied"|"error",Text>={
  not_provisioned:{ar:"التخزين السحابي للمسودات غير مُجهّز بعد لهذا الحساب.",en:"Cloud draft storage is not set up for this account yet."},
  permission_denied:{ar:"ليست لديك صلاحية الحفظ السحابي لهذا الحساب.",en:"You do not have permission to save cloud drafts for this account."},
  error:{ar:"تعذّر الحفظ السحابي. حاول مرة أخرى بعد قليل.",en:"Cloud save failed. Please try again shortly."},
};
/** Human text for a non-saved, non-conflict save result. Raw codes never reach the user. */
export function cloudSaveFailureText(result:Exclude<SaveResult,{status:"saved"}|{status:"conflict"}>,en:boolean):string{
  return pick(SAVE_FAILURE[result.status]??SAVE_FAILURE.error,en);
}

/* ---- Unsaved work ---- */
/**
 * The active flow is "dirty against the cloud" when a cloud draft of it was loaded and the
 * local document differs from it. local_only / cloud_only / identical are not dirty.
 */
export function cloudDraftDirty(comparison:DraftComparison|null,activeFlowId:string):boolean{
  return !!comparison?.items.some(i=>i.flowKey===activeFlowId&&i.status==="different");
}
/**
 * Work that would be lost on leaving: edits since load whose browser autosave has not
 * completed (pending, failed or paused), or a cloud draft the local flow has diverged from.
 */
export function hasUnsavedWork(input:{edited:boolean;saveState:"saved"|"saving"|"paused"|"failed";cloudDirty:boolean}):boolean{
  return (input.edited&&input.saveState!=="saved")||input.cloudDirty;
}
export const LEAVE_CONFIRM_TEXT:Text={
  ar:"لديك تغييرات غير محفوظة قد تضيع عند المغادرة. هل تريد المغادرة؟",
  en:"You have unsaved changes that will be lost if you leave. Leave anyway?",
};
