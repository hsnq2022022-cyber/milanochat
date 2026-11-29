> Source: full report as delivered in the session (task F-1, READ-ONLY). Copied without summarisation.

# تدقيق Flow System: الاكتمال والجاهزية للإطلاق العام

**الخلاصة:** النظام غير جاهز للإطلاق لكل الحسابات. الخلل ليس في الكود الأساسي، فالمحرك الأساسي والتفعيل لحساب واحد عليهما أدلة. المشكلة في أن التوسع **غير ممكن حالياً بقلب مفتاح**، لأنه يتطلب ثلاث خطوات يدوية لكل مستأجر خارج التطبيق. اختبارات عزل المستأجرين على قاعدة بيانات لم تُنفَّذ، والاختبارات المحلية التي شغّلتها هي التي نجحت فقط.

كل ما كتبته مبني على قراءة الكود، واستعلامات `SELECT` تجميعية فقط على الإنتاج بلا أي معرّفات أو محتوى، وقراءة سجل GitHub Actions. لم أعدّل شيئاً ولم أرسل أو أشغّل أي تنفيذ. اشتغلتُ في الجلسة الرئيسية بلا subagents، كما طلبت.

## A. الملخص التنفيذي

**أهم العوائق أمام الإطلاق العام:**
1. التفعيل لأي عميل يحتاج **ثلاثة أشياء يدوية** بعيداً عن التطبيق:
   - صف في `automation_flow_tenant_switches`.
   - صف في `automation_flow_canary_accounts`، ولا يكتبه إلا operator على قاعدة البيانات.
   - إضافة معرّف الحساب إلى السر `FLOW_DURABLE_CANARY_ACCOUNT_ID`.
2. الإنتاج الحالي فيه مستأجر واحد من 10 مستأجرين (5 منهم نشطون) لديه مفاتيح تشغيل Flow.
3. المسار "المتقدم" (الأزرار والتأخير والإجراءات الداخلية) **Instagram فقط**، حتى مع تشغيل `FLOW_MULTICHANNEL_ENABLED`.
4. العميل العادي لا يملك إدارة الإصدارات أو التراجع. هذه الإجراءات للـ operator فقط.
5. لا يوجد دليل تنفيذي على نجاح اختبارات العزل أو اختبارات SQL (غير مُشغَّلة هنا).

## B. مصفوفة الاكتمال

| الميزة | الحالة | الدليل | الناقص |
|---|---|---|---|
| محرر Flow (واجهة) | PARTIAL | 10 أنواع عقد في `src/flow/model.ts:12`، تكرار تدفق في `store.ts:74`، تراجع/إعادة في `FlowBuilder.tsx:214` | لم أفحص كل زر وحالة التحميل والخطأ. اختبارات Playwright موجودة لكن لم تُشغَّل. |
| حفظ المسودات السحابية | PARTIAL | `cloudDraft.ts`، جدول `automation_flow_drafts` (صف واحد) | تعارض الحفظ (`conflict`) موجود في الكود، ولم أفحص كيف تعرضه الواجهة. |
| النشر (`publish_live`) | COMPLETE للمسار الأساسي | `flow-publication/index.ts:453`، جدول publications فيه 4 إصدارات | لا مسار للعميل لاختيار إصدار أو التراجع. |
| التفعيل/التراجع | PARTIAL | `activate`/`rollback` في `index.ts:510`، وهما للـ operator فقط (`operatorAuth.ts:41-43`) | لا مسار للعميل. |
| تناسق الإصدارات (v4 مقابل v2) | **UNKNOWN تاريخياً، متسق الآن** | الإنتاج: النشط `rev=4`، المنشور 1 إلى 4 | لم أتمكن من إعادة إنتاج الحالة المبلّغ عنها. |
| ظهور "لا يوجد إصدار منشور" | UNKNOWN | الواجهة للعميل تستدعي `accounts` فقط، و`list` للـ operator (`useFlowActivation.ts`) | لم أفحص نص الواجهة الفعلي. |
| تشغيل المحرك الأساسي (Instagram) | PARTIAL مع دليل إنتاج | 20 تشغيلاً مكتملاً، 19 رسالة `settled`، حالة أخرى `uncertain` (انظر الملاحظات) | سلامة الاستمرارية والتجديد تحتاج فحص عمال التنفيذ، ولم أقرأ `flow-runtime-worker/index.ts` بتفصيل. |
| التأخير (delay) | PARTIAL | أُعلنت جدولة cron للإيقاظ، و`wake` يعمل لـ Instagram فقط (`eligibility.ts:244`) | لا إيقاظ لـ WhatsApp/Facebook. 20 صف delay معلّق في `outbox` (انظر الملاحظات). |
| الأزرار والتفاعلية | UNKNOWN للإنتاج | الكود في `flowDurableIngress.ts`، يعمل خلف `FLOW_RICH_BUTTONS_ENABLED` | لم أتحقق من قيمة العلم ولا من اختبار حقيقي. |
| إرسال الصور | DISABLED (مقصود) | `FLOW_MEDIA_SEND_ENABLED` و`message:image` (`activationGates.ts:112-116`) | حسب قرارك السابق. |
| WhatsApp / Facebook | PARTIAL | تنفيذ في `multichannelSend.ts`، يتطلب `FLOW_MULTICHANNEL_ENABLED` | الإنتاج الفعلي للمسار الأساسي للرسائل النصية Instagram فقط. DM لهما "لا يُصرَّح به إنتاجياً" (`activationGates.ts` قبل `if(!canary&&!production)`). |
| التسليم والحالة غير المؤكدة | PARTIAL | حالات `settled`/`uncertain`/`cancelled` في الإنتاج | صف `uncertain` واحد عمره 14 يوماً (2026-11-15) بلا إجراء تلقائي ظاهر. |
| الاسترداد بعد الفشل | PARTIAL | `leaseRecovery.ts` ومهاتان cron (`wake`، `outbox`) | لا cron لاسترداد الوارد (`flow_inbound_recovery_cron.review.sql` مقترح فقط). المهام الفعلية 2 فقط. |

## C. جرد قيود الـ canary

| الموقع | القيد | السلوك الحالي | ضروري أم قديم؟ | متطلبات التوسع | خطر الإزالة المبكرة |
|---|---|---|---|---|---|
| `_shared/durableAccounts.ts:35` | قائمة معرّفات في سر `FLOW_DURABLE_CANARY_ACCOUNT_ID`، سقف 200 | تمنع أي حساب غير مدرج | **ضروري** كخط دفاع، **سقفه قيد توسع** | استبدالها بمصدر في قاعدة البيانات أو رفع السقف | خدمة حسابات غير مجهزة |
| `automation_flow_canary_accounts` | مفتاح `(tenant_id, platform)`، الكتابة لـ operator فقط | صف واحد فقط في الإنتاج | **ضروري كأمان**، لكنه **عنق زجاجة** | مسار تهيئة (provisioning) آمن | حسابات تعمل دون موافقة |
| الكود: `milan-api/index.ts:2934` | مقارنة `===` مع السر مباشرة | **لا تدعم القائمة المفصولة بفواصل** (بخلاف `durableAccountAllowed`) | **قديم/تناقض** | استعمال `durableAccountAllowed` | تأثير على تفاعلات WhatsApp عند أكثر من حساب |
| `automation_flow_global_switch` | عام | `enabled = true` | ضروري (kill switch) | لا يتغير | — |
| `automation_flow_tenant_switches` | `enabled` + `production_approved` لكل مستأجر | صف واحد فقط من 10 مستأجرين | ضروري | تهيئة تلقائية بمعايير الأهلية | تفعيل بلا موافقة تجارية |
| `FLOW_DURABLE_INGRESS_ENABLED`، `..._ACTIVATION_READY`، `FLOW_WORKERS_OPERATOR_RELEASE`، `FLOW_OUTBOX_SEND_ENABLED`، `FLOW_ATOMIC_CONSUME_READY` | مفاتيح تشغيل بيئة | **القيم غير قابلة للقراءة هنا (UNKNOWN)** | ضرورية | — | — |
| `FLOW_RICH_BUTTONS_ENABLED`، `FLOW_DURABLE_SCHEDULER_ENABLED`، `FLOW_INTERNAL_ACTIONS_ENABLED`، `FLOW_AI_STEP_ENABLED`+`FLOW_RAG_ENABLED`، `FLOW_COMMENT_AUTOMATION_ENABLED` | مفاتيح لكل ميزة | UNKNOWN | ضرورية حتى اجتياز اختبار فعلي | اختبار إنتاجي لكل ميزة | رسائل مكررة أو مفقودة |
| `FLOW_MULTICHANNEL_ENABLED` | WhatsApp وFacebook | افتراضي OFF | ضروري | إكمال الدعم (انظر التأخير) | — |
| `FLOW_OPERATOR_USER_IDS` (`operatorAuth.ts`) | ما عدا 5 إجراءات، كل شيء للـ operator | العميل لا يرى الإصدارات | **تصميم مقصود** للتبسيط | مسار عميل آمن إن أردت إظهار الإصدارات | — |
| `VITE_ENABLE_FLOW_CANARY_CONTROLS` (`FlowPublicationPanel.tsx:88`) | واجهة فقط | إخفاء/إظهار عناصر | قيد واجهة (الخادم هو المرجع) | — | — |
| `FLOW_PUBLICATION_CANARY_*` | canary اختباري | `testCanaryArmed` | ضروري للاختبار | — | — |
| `wake` يقبل Instagram فقط (`eligibility.ts:244`) | منصة | تأخير WhatsApp/Facebook لا يستأنف | **قيد وظيفي، لا أمني** | توسيع المنصات واختبارها | تشغيلات عالقة |

**أسئلتك:**
1. **للـ canary فقط:** كل المسار المتقدم (الأزرار، التأخير، الإجراءات الداخلية)، والتعليقات، وWhatsApp/Facebook، وكلها Instagram-مقيدة.
2. **متاح للجميع:** لا شيء من Flow. المسار الأساسي نفسه يتطلب مفاتيح المستأجر والموافقة. الرد التقليدي بالذكاء الاصطناعي هو البديل العام.
3. **ضرورية:** المفتاح العام، ومفاتيح المستأجر والموافقة، وأعلام الميزات، والسجل.
4. **تبدو قديمة:** المقارنة `===` في `index.ts:2934`، وسقف 200 معرّف، ومنصة `wake`.
5. **المطلوب:** مسار تهيئة آمن، وتوحيد فحص الحسابات، وتوسيع `wake`، واختبارات عزل ناجحة، وتجربة تدريجية.

## D. خريطة التعاقد بين الطبقات

- **حفظ:** واجهة (`cloudDraft.ts`) ← `automation_flow_drafts` (الكتابة من الواجهة، الحقل `draft_revision`). أما `flow-publication` فلا يخزن مسودات.
- **نشر:** واجهة ← `flow-publication` `publish_live` ← التحقق ← `flow_publish_revision` (RPC) ← `automation_flow_publications` (إصدار ثابت) ← بوابات التفعيل ← `flow_activate_revision` ← `automation_flow_activations` (مفتاح فريد `tenant,account,platform,flow_key`).
- **استقبال:** Meta webhook ← `milan-api` ← تخزين الرسالة ← `routeInbound` ← مطالبة حصرية (`automation_message_claims`) ← `flowDurableIngress` ← `flow_claim_begin_durable_run` ← `automation_flow_runs`.
- **تنفيذ/تسليم:** `automation_flow_outbox` ← `flow-outbox-worker` ← بوابة الإنتاج (`productionGate.ts`) ← إرسال Meta ← `automation_flow_delivery_attempts`.
- **إيقاظ:** cron `milanochat-flow-durable-wake-v1` ← `flow-runtime-worker` ← `eligibility.ts`.

## E. خريطة التغطية بالاختبارات

| ما فُحص | النتيجة |
|---|---|
| ملفات `tests/flow-*.test.ts` + `tests/security-*.test.ts` + `src/flow/*.test.ts` | **824 اختباراً: 804 ناجح، 17 ملفاً فاشلاً، 3 متخطى** |
| سبب الفشل | فحصتُ 6 من 17: كلها `ERR_MODULE_NOT_FOUND` أو `Deno is not defined` أو مخطط URL غير مدعوم، أي **بيئة** (لا `node_modules`، ولا Deno). **لم أفحص الـ 11 الباقية**، فلا أحكم عليها. |
| اختبارات SQL (`*.test.mjs`) | **لم تُشغَّل** (تحتاج قاعدة اختبار) |
| Playwright E2E | **لم تُشغَّل** |
| CI | سجل `main` يُظهر نجاح عمليات النشر اليدوية (milan-api، flow-outbox-worker، channels). **لم أستعلم عن نتائج مسارات `flow-*-ci` نفسها (UNKNOWN).** |
| الإنتاج | 28 تشغيلاً و48 صف outbox (دليل جزئي لمسار Instagram النصي فقط) |

**سيناريوهات بلا دليل:** عزل متعدد المستأجرين بقاعدة فعلية، التراجع بين الإصدارات، استئناف التأخير بعد إعادة تشغيل العامل، وتكرار الرسائل عند إعادة المحاولة.

## F. أحكام الجاهزية

| المحور | الحكم |
|---|---|
| واجهة المحرر | **UNKNOWN** (لم تُفحص كل الأزرار) |
| دورة الحياة والنشر | **PARTIAL**: يعمل للمسار الأساسي، ولا مسار للعميل للإصدارات |
| موثوقية التنفيذ | **PARTIAL**: دليل إنتاج محدود لحساب واحد |
| قدرات القنوات | **Instagram نصي فقط مُثبت**؛ البقية PARTIAL أو UNKNOWN |
| عزل المستأجرين | **UNKNOWN**: RLS مُفعَّل على كل جداول `public` (من `list_tables`)، لكن اختبارات العزل غير مُنفَّذة، ولم أستخدم `get_advisors` |
| الموثوقية التشغيلية | **PARTIAL**: مهمتا cron فقط، ولا استرداد وارد، وصف غير مؤكد قديم |
| الإطلاق لكل الحسابات | **FAIL / غير جاهز** |

**معايير القبول الـ12:**

| # | المعيار | الحكم |
|---|---|---|
| 1 | عزل المستأجرين | UNKNOWN |
| 2 | تفويض الحساب والقناة | UNKNOWN (الكود مقيد، بلا اختبار منفَّذ) |
| 3 | معالجة وارد idempotent | PASS جزئي: مطالبة حصرية `automation_message_claims` مع 66 صفاً، لكن الاختبار لم يُشغَّل |
| 4 | إعادة محاولة بلا تكرار | UNKNOWN |
| 5 | outbox وفشله | PARTIAL: حالة `uncertain` واحدة بلا إغلاق |
| 6 | استرداد التنفيذ المعلّق | FAIL: لا cron استرداد وارد |
| 7 | النشر والتراجع | PARTIAL |
| 8 | قنوات منقطعة | UNKNOWN في هذا التدقيق (تغطيها تعديلات `needs_reauth` المنفصلة) |
| 9 | قابلية المراقبة | UNKNOWN |
| 10 | لا قيود canary غير ضرورية | **FAIL** |
| 11 | لا تسرب بين المستأجرين | UNKNOWN |
| 12 | تناسق التعاقدات | PARTIAL: ظهر تناقض `index.ts:2934` |

## G. الأعمال المتبقية

| الأولوية | المهمة | المشكلة والدليل | الحل | الفائدة | المخاطر | التعقيد |
|---|---|---|---|---|---|---|
| **P0** | تشغيل اختبارات العزل وSQL على قاعدة اختبار معزولة | معيارا 1 و11 UNKNOWN | مشروع أو فرع Supabase تجريبي | يُغلق أهم نقطة أمنية قبل التوسع | يحتاج بيئة اختبار | متوسط |
| **P0** | حسم الصف `uncertain` | عمره 14 يوماً بلا إجراء | مراجعة يدوية وتحديد السياسة | سلامة التسليم | لا شيء | منخفض |
| **P1** | مسار تهيئة مستأجر (3 خطوات يدوية) | `canary_accounts` صف واحد، `tenant_switches` صف واحد | أداة تهيئة آمنة بموافقة صريحة | شرط الإطلاق العام | الحذر من تفعيل بلا موافقة | عالٍ |
| **P1** | توحيد فحص الحساب في `index.ts:2934` | مقارنة `===` لا تدعم القائمة | استخدام `durableAccountAllowed` | تناسق | منخفض | منخفض |
| **P1** | `wake` لـ WhatsApp/Facebook | `eligibility.ts:244` | توسيع بعد اختبار | تأخير متعدد القنوات | تشغيلات عالقة | متوسط |
| **P1** | cron استرداد الوارد | مهمتان فقط في `cron.job` | الموافقة على `flow_inbound_recovery_cron.review.sql` | استرداد الأحداث المعلّقة | يحتاج موافقتك | منخفض |
| **P1** | واجهة عميل لحالة النشر (دون كشف الإصدارات) | العميل لا يرى الحالة | عرض الحالة فقط | تجربة أبسط | — | متوسط |
| **P1** | اتساق سجل الترحيلات | 18 ملفاً في المستودع بلا مطابق بالاسم في سجل Supabase، بعضها مُطبَّق باسم آخر (مثل `flow_runtime_advance_production_gate`)، وجداول بعضها موجود | مطابقة سجلية قبل أي إعادة بناء | منع انجراف | لا تعديل بلا موافقة | متوسط |
| **P2** | تنظيف صفوف `delay` المعلّقة | 20 صفاً من 2026-11-09 إلى 11-28، والعامل لا يعالج إلا `message`/`question`/`message_image` (`index.ts:99`) | تحديد إن كانت علامات بتصميم أم تراكماً | منع نمو الجدول | لا شيء | منخفض |
| **P2** | مراقبة وتقارير أخطاء | UNKNOWN | لوحة بسيطة | تشغيل | — | متوسط |
| **OPTIONAL** | الصور | معطّل بقرارك | بعد مراجعة المخاطر | — | — | — |

## H. التسلسل المقترح

1. اختبارات العزل وSQL على قاعدة معزولة (مستقلة).
2. حسم الصف `uncertain` (مستقل).
3. توحيد `index.ts:2934` (مستقل، صغير).
4. مطابقة سجل الترحيلات (مستقلة).
5. cron الاسترداد (بعد موافقتك الصريحة).
6. مسار التهيئة (يتطلب 1 و3 أولاً).
7. تجربة على 2 إلى 3 مستأجرين فعليين قبل أي توسع.
8. توسيع `wake` للقنوات الأخرى (بعد 7).

## ما فحصته وما لم أفحصه

**فُحص:** `supabase/functions/_shared/durableAccounts.ts` و`durableRegistry.ts`، و`flow-publication` (`index.ts`، `activationGates.ts`، `capabilities.ts`، `registryGate.ts`، `operatorAuth.ts`)، و`flow-outbox-worker/productionGate.ts` وأجزاء من `index.ts`، و`flow-runtime-worker/eligibility.ts`، وأجزاء من `milan-api` (`index.ts`، `flowDurableIngress.ts`)، وهيكل الترحيلات، و`src/flow` (`revisionSelection.ts`، `useFlowActivation.ts`، `FlowPublicationPanel.tsx`، `cloudDraft.ts`، `model.ts`، `library.ts`)، وتشغيل 824 اختباراً محلياً.

**مصادر خارجية:** قراءة Supabase (قائمة الترحيلات، الدوال، الجداول، استعلامات `SELECT` تجميعية)، وسجل GitHub Actions على `main`.

**لم أفحصه:** `flow-runtime-worker/index.ts` بتفصيل، وتفاصيل إرسال WhatsApp/Facebook، وكل أزرار المحرر، و`get_advisors`، وقيم الأسرار والمتغيرات (لا يمكن قراءتها).

**قيود الوصول:** لا أستطيع قراءة قيم متغيرات البيئة، ولا تشغيل SQL/Playwright/Deno هنا، ولا فحص الواجهة المنشورة.

توقفتُ هنا ولم أنفّذ أي إصلاح أو إطلاق، وأنتظر قرارك.
