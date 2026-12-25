import { LayoutTemplate, X } from "lucide-react";
import { FLOW_TEMPLATES, type FlowTemplate } from "./templates";
import type { FlowDocument, Platform } from "./model";
import type { FlowLanguage } from "./uiLocale";

type Props = {
  language: FlowLanguage;
  platform?: Platform;
  onSelect: (doc: FlowDocument) => void;
  onClose: () => void;
};

export default function TemplateGallery({ language, platform = "instagram", onSelect, onClose }: Props) {
  const en = language === "en";

  const handleUse = (tpl: FlowTemplate) => {
    const doc = tpl.build(platform);
    onSelect(doc);
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-[90] flex items-center justify-center bg-black/70 p-3"
      dir={en ? "ltr" : "rtl"}
      data-testid="template-gallery"
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-label={en ? "Template Gallery" : "معرض القوالب الجاهزة"}
        className="flex max-h-[85dvh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-[#173D30] bg-[#0B241C] text-white shadow-2xl"
      >
        <header className="flex items-center justify-between gap-3 border-b border-[#173D30] p-4">
          <div className="flex items-center gap-2 text-sm font-bold">
            <LayoutTemplate size={19} className="text-[#3DD189]" />
            {en ? "Template Gallery" : "معرض القوالب الجاهزة"}
          </div>
          <button
            type="button"
            className="min-h-10 rounded-xl border border-[#173D30] bg-[#0F2E24] px-3 py-1.5 text-xs hover:border-[#3DD189]"
            aria-label={en ? "Close template gallery" : "إغلاق معرض القوالب"}
            onClick={onClose}
          >
            <X size={16} />
          </button>
        </header>
        <div className="space-y-3 overflow-y-auto p-4 text-sm">
          <p className="text-xs leading-6 text-[#B8CAC2]">
            {en
              ? "Create a ready-to-edit draft flow in one click. Templates are never published automatically."
              : "أنشئ مسودة تدفق جاهزة للتعديل بضغطة واحدة. القوالب لا تُنشر تلقائياً أبداً."}
          </p>
          <div className="grid gap-3">
            {FLOW_TEMPLATES.map(tpl => (
              <div
                key={tpl.id}
                data-testid={`template-card-${tpl.id}`}
                className="rounded-xl border border-[#173D30] bg-[#0F2E24] p-4 space-y-2.5"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <h3 className="font-bold text-white">{en ? tpl.name.en : tpl.name.ar}</h3>
                    <p className="mt-1 text-xs leading-5 text-[#B8CAC2]">
                      {en ? tpl.description.en : tpl.description.ar}
                    </p>
                  </div>
                  <button
                    type="button"
                    data-testid={`template-use-${tpl.id}`}
                    className="min-h-10 shrink-0 rounded-xl bg-[#3DD189] px-4 py-2 text-xs font-bold text-[#071913] hover:opacity-90"
                    onClick={() => handleUse(tpl)}
                  >
                    {en ? "Use Template" : "استخدام القالب"}
                  </button>
                </div>
                <ul className="list-inside list-disc space-y-1 text-xs text-[#9CB5AA]">
                  {(en ? tpl.stepsSummary.en : tpl.stepsSummary.ar).map((s, i) => (
                    <li key={i}>{s}</li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </div>
      </section>
    </div>
  );
}
