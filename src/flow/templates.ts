/**
 * Extensible ready-made flow templates (Template Gallery).
 *
 * Future templates (FAQ, escalation, tagging, etc.) can be appended to
 * `FLOW_TEMPLATES` without changing the gallery UI. Every template produces a
 * fresh, draft-only `FlowDocument` that passes `validateDocument` with zero errors.
 */
import { edgeFor, makeNode, type FlowDocument, type Platform } from "./model.ts";
import { uuid } from "../lib/uuid.ts";

export type FlowTemplateCategory = "booking" | "faq" | "escalation" | "tagging";

export type FlowTemplate = {
  id: string;
  category: FlowTemplateCategory;
  name: { ar: string; en: string };
  description: { ar: string; en: string };
  stepsSummary: { ar: string[]; en: string[] };
  build: (platform?: Platform) => FlowDocument;
};

export const BOOKING_CLOSING_MESSAGE_AR = "استلمنا طلب الحجز وسيؤكده الموظف";
export const BOOKING_CLOSING_MESSAGE_EN = "We received your booking request and a staff member will confirm it.";

export function buildBookingTemplate(platform: Platform = "instagram"): FlowDocument {
  const trigger = makeNode("trigger", { x: 100, y: 0 }, {
    title: "بداية طلب الحجز",
    platform,
    triggerMode: "message",
    keywords: "",
  });
  const askName = makeNode("question", { x: 100, y: 150 }, {
    title: "الاسم الكامل",
    text: "أهلاً بك! لحجز موعدك، ما هو اسمك الكامل؟",
    inputMode: "text",
    inputField: "customer_name",
    options: [],
  });
  const askPhone = makeNode("question", { x: 100, y: 300 }, {
    title: "رقم الهاتف",
    text: "ممتاز! ما هو رقم هاتفك للتواصل وتأكيد الموعد؟",
    inputMode: "phone",
    inputField: "customer_phone",
    options: [],
  });
  const askDetails = makeNode("question", { x: 100, y: 450 }, {
    title: "تفاصيل الحجز",
    text: "ما هي الخدمة المطلوبة والموعد المفضّل لديك؟",
    inputMode: "text",
    inputField: "booking_details",
    options: [],
  });
  const tagNode = makeNode("action", { x: 100, y: 600 }, {
    title: "وسم طلب الحجز",
    actionType: "tag",
    actionValue: "طلب حجز",
  });
  const notifyNode = makeNode("action", { x: 100, y: 750 }, {
    title: "إشعار الموظفين",
    actionType: "notify",
    actionValue: "طلب حجز جديد بانتظار تأكيد الموظف",
  });
  const closingMsg = makeNode("message", { x: 100, y: 900 }, {
    title: "رسالة استلام الطلب",
    text: BOOKING_CLOSING_MESSAGE_AR,
    options: [],
  });
  const endNode = makeNode("end", { x: 100, y: 1050 }, {
    title: "إنهاء",
  });

  // Ensure fresh unique IDs on every call
  const nodes = [trigger, askName, askPhone, askDetails, tagNode, notifyNode, closingMsg, endNode].map(n => ({
    ...n,
    id: uuid(),
  }));

  const edges = [];
  for (let i = 0; i < nodes.length - 1; i++) {
    const isTypedQuestion = nodes[i].data.kind === "question" && nodes[i].data.inputMode !== "buttons";
    const sourceHandle = isTypedQuestion ? "valid" : "next";
    edges.push(edgeFor({
      source: nodes[i].id,
      sourceHandle,
      target: nodes[i + 1].id,
      targetHandle: "in",
    }, isTypedQuestion ? "صحيح" : "التالي"));
  }

  return {
    version: 3,
    name: "قالب طلب حجز",
    nodes,
    edges,
  };
}

export const FLOW_TEMPLATES: FlowTemplate[] = [
  {
    id: "booking-request",
    category: "booking",
    name: { ar: "قالب طلب حجز", en: "Booking Request Template" },
    description: {
      ar: "يجمع بيانات الزبون، يضيف وسم الحجز، يُشعر الموظفين، ويرسل رسالة استلام بانتظار التأكيد (لا يؤكد الحجز تلقائياً).",
      en: "Collects customer details, tags the request, notifies staff, and sends an acknowledgement awaiting staff confirmation.",
    },
    stepsSummary: {
      ar: [
        "جمع بيانات العميل (الاسم، الهاتف، التفاصيل)",
        "وسم طلب الحجز (tag)",
        "إشعار الموظفين (notify)",
        "رسالة ختامية: «استلمنا طلب الحجز وسيؤكده الموظف»",
      ],
      en: [
        "Collect customer details (name, phone, details)",
        "Tag booking request",
        "Notify staff",
        "Closing message awaiting staff confirmation",
      ],
    },
    build: buildBookingTemplate,
  },
];

export function getFlowTemplate(id: string): FlowTemplate | undefined {
  return FLOW_TEMPLATES.find(t => t.id === id);
}
