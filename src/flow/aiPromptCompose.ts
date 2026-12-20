/** Completes the AI description from guided choices (plain Arabic lines only; no customer data). */
const CHANNEL_NAME: Record<string, string> = { instagram: "Instagram", facebook: "Facebook", whatsapp: "WhatsApp" };
export function composePrompt(choices: Record<string, string>, free: string): string {
  const lines: string[] = [];
  if (choices.channel) lines.push("القناة: " + CHANNEL_NAME[choices.channel]);
  if (choices.trigger) lines.push("بداية التدفق: " + choices.trigger);
  if (choices.goal) lines.push("الهدف: " + choices.goal);
  if (choices.buttons) lines.push(choices.buttons);
  const text = free.trim();
  return [...lines, ...(text ? ["التفاصيل: " + text] : [])].join("\n");
}

