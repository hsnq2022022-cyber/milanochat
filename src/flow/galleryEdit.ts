/**
 * PURE gallery editing (no React, no IO). Every function takes the whole
 * FlowDocument and returns a NEW document (or the same one when the change is
 * refused), so the UI applies it with ONE store.replace = ONE undo step.
 * Data shape and rules: galleryQuestion.ts. A removed button always drops its
 * edge (cleanEdges); cardId is never dropped from a kept gallery button.
 */
import type { Choice, ContentBlock, FlowDocument, FlowNode } from "./model.ts";
import { isGalleryQuestion, GALLERY_MIN_CARDS, GALLERY_MAX_CARDS, GALLERY_MAX_BUTTONS_PER_CARD,
  GALLERY_TITLE_MAX, GALLERY_SUBTITLE_MAX, GALLERY_BUTTON_TITLE_MAX } from "./galleryQuestion.ts";

type Ids = () => string;
const clip = (s: string, max: number) => [...s].slice(0, max).join("");

/** Drops the edges of options that no longer exist on the node ("next"/typed ports are kept as before). */
export function cleanEdges(doc: FlowDocument, nodeId: string): FlowDocument {
  const node = doc.nodes.find(n => n.id === nodeId);
  if (!node) return doc;
  const valid = new Set(node.data.options.filter(o => !o.action || o.action === "step").map(o => o.id));
  const edges = doc.edges.filter(e => e.source !== nodeId || e.sourceHandle === "next" || valid.has(e.sourceHandle || ""));
  return edges.length === doc.edges.length ? doc : { ...doc, edges };
}

function update(doc: FlowDocument, nodeId: string, change: (n: FlowNode) => Partial<FlowNode["data"]> | null): FlowDocument {
  const node = doc.nodes.find(n => n.id === nodeId);
  if (!node || node.data.kind !== "question") return doc;
  const part = change(node);
  if (!part) return doc;
  return cleanEdges({ ...doc, nodes: doc.nodes.map(n => n.id === nodeId ? { ...n, data: { ...n.data, ...part } } : n) }, nodeId);
}

const blankCard = (ids: Ids): ContentBlock => ({ id: ids(), type: "image", url: "", text: "" });
const blankButton = (cardId: string, n: number, ids: Ids): Choice =>
  ({ id: ids(), label: "زر " + n, buttonType: "button", action: "step", cardId });

/** Question (empty or single image card) -> gallery with 2 cards. Never touches a node that already is a gallery. */
export function toGallery(doc: FlowDocument, nodeId: string, ids: Ids): FlowDocument {
  return update(doc, nodeId, n => {
    const d = n.data;
    if (isGalleryQuestion(d)) return null;
    const first = (d.contentBlocks || []).find(b => b.type === "image");
    const card1: ContentBlock = first
      ? { id: first.id, type: "image", url: first.url || "", text: clip(first.text || d.text || "", GALLERY_TITLE_MAX) }
      : { ...blankCard(ids), text: clip(d.text || "", GALLERY_TITLE_MAX) };
    const card2 = blankCard(ids);
    // Only step buttons survive (website/flow actions are not allowed in a gallery); at most 3 on card 1.
    const kept = d.options.filter(o => !o.action || o.action === "step").slice(0, GALLERY_MAX_BUTTONS_PER_CARD)
      .map(o => ({ ...o, label: clip(o.label, GALLERY_BUTTON_TITLE_MAX), action: "step" as const, url: undefined, targetFlowId: undefined, cardId: card1.id }));
    const options = [...(kept.length ? kept : [blankButton(card1.id, 1, ids)]), blankButton(card2.id, 1, ids)];
    return { inputMode: "buttons", text: "", image: "", contentBlocks: [card1, card2], options };
  });
}

/** Gallery -> normal question: card 1 becomes the question (title = text, image kept as an image card when set). */
export function fromGallery(doc: FlowDocument, nodeId: string): FlowDocument {
  return update(doc, nodeId, n => {
    const d = n.data;
    if (!isGalleryQuestion(d)) return null;
    const card = (d.contentBlocks || []).find(b => b.type === "image");
    const options = d.options.filter(o => !card || o.cardId === card.id).map(o => {
      const { cardId: _drop, ...rest } = o; void _drop; return rest as Choice;
    });
    const image = card && card.url ? [{ id: card.id, type: "image" as const, url: card.url, text: "" }] : [];
    return { inputMode: "buttons", text: card?.text || "", image: "", contentBlocks: image, options };
  });
}

export function addCard(doc: FlowDocument, nodeId: string, ids: Ids): FlowDocument {
  return update(doc, nodeId, n => {
    const blocks = n.data.contentBlocks || [];
    if (!isGalleryQuestion(n.data) || blocks.length >= GALLERY_MAX_CARDS) return null;
    const card = blankCard(ids);
    return { contentBlocks: [...blocks, card], options: [...n.data.options, blankButton(card.id, 1, ids)] };
  });
}

/** Refuses (returns the same doc) below GALLERY_MIN_CARDS; its buttons and their edges are removed. */
export function removeCard(doc: FlowDocument, nodeId: string, cardId: string): FlowDocument {
  return update(doc, nodeId, n => {
    const blocks = n.data.contentBlocks || [];
    if (!isGalleryQuestion(n.data) || blocks.length <= GALLERY_MIN_CARDS || !blocks.some(b => b.id === cardId)) return null;
    return { contentBlocks: blocks.filter(b => b.id !== cardId), options: n.data.options.filter(o => o.cardId !== cardId) };
  });
}

export function moveCard(doc: FlowDocument, nodeId: string, cardId: string, dir: -1 | 1): FlowDocument {
  return update(doc, nodeId, n => {
    const blocks = [...(n.data.contentBlocks || [])];
    const i = blocks.findIndex(b => b.id === cardId), j = i + dir;
    if (!isGalleryQuestion(n.data) || i < 0 || j < 0 || j >= blocks.length) return null;
    [blocks[i], blocks[j]] = [blocks[j], blocks[i]];
    return { contentBlocks: blocks };
  });
}

/** Title / subtitle / image of one card; lengths are clamped to the Meta limits. */
export function patchCard(doc: FlowDocument, nodeId: string, cardId: string, part: { title?: string; subtitle?: string; url?: string }): FlowDocument {
  return update(doc, nodeId, n => {
    if (!isGalleryQuestion(n.data)) return null;
    return { contentBlocks: (n.data.contentBlocks || []).map(b => {
      if (b.id !== cardId) return b;
      const next: ContentBlock = { ...b };
      if (part.title !== undefined) next.text = clip(part.title, GALLERY_TITLE_MAX);
      if (part.url !== undefined) next.url = part.url;
      if (part.subtitle !== undefined) {
        const sub = clip(part.subtitle, GALLERY_SUBTITLE_MAX);
        if (sub) next.subtitle = sub; else delete next.subtitle;
      }
      return next;
    }) };
  });
}

export function addButton(doc: FlowDocument, nodeId: string, cardId: string, ids: Ids): FlowDocument {
  return update(doc, nodeId, n => {
    const own = n.data.options.filter(o => o.cardId === cardId);
    if (!isGalleryQuestion(n.data) || !(n.data.contentBlocks || []).some(b => b.id === cardId) || own.length >= GALLERY_MAX_BUTTONS_PER_CARD) return null;
    // Insert after the card's last button so options stay grouped by card order.
    const last = n.data.options.lastIndexOf(own[own.length - 1]);
    const options = [...n.data.options];
    options.splice(last < 0 ? options.length : last + 1, 0, blankButton(cardId, own.length + 1, ids));
    return { options };
  });
}

/** Keeps at least one button per card (a card without buttons is refused by the engine). */
export function removeButton(doc: FlowDocument, nodeId: string, optionId: string): FlowDocument {
  return update(doc, nodeId, n => {
    const o = n.data.options.find(x => x.id === optionId);
    if (!isGalleryQuestion(n.data) || !o || n.data.options.filter(x => x.cardId === o.cardId).length <= 1) return null;
    return { options: n.data.options.filter(x => x.id !== optionId) };
  });
}

/** Label only (clamped to 20); cardId and every other field are preserved by the spread. */
export function patchButtonLabel(doc: FlowDocument, nodeId: string, optionId: string, label: string): FlowDocument {
  return update(doc, nodeId, n => isGalleryQuestion(n.data)
    ? { options: n.data.options.map(o => o.id === optionId ? { ...o, label: clip(label, GALLERY_BUTTON_TITLE_MAX) } : o) } : null);
}
