تقرير F-2: تدقيق Runtime / Delivery / Recovery (قراءة فقط)

الخلاصة: مسار التسليم الأساسي في Flow مصمم وفق مبدأ at-most-once بعد حجز محاولة التسليم: لا توجد آلية إعادة إرسال ثانية عبر مسار Flow الحالي بعد الحجز، وفق الأدلة المفحوصة. هذا الحكم محدود بمسار Flow ولا يعني استحالة التكرار على مستوى Meta أو الشبكة أو بقية مسارات النظام.

الخطر الأهم الذي كشفه التدقيق هو الفقدان الصامت، ومن الحالات التي ظهرت في الأدلة:

1. حفظ حدث الوارد قبل المطالبة به (claim)، دون مسار استرداد تلقائي فعّال لهذه الحالة في الإنتاج.
2. استنفاد محاولات الإيقاظ، بما قد يؤدي إلى إنهاء التشغيل بحالة "lease_exhausted".
3. حالة "uncertain" التي لا يوجد لها مسار تلقائي لحسم النتيجة أو إعادة الإرسال.

ملاحظة مهمة: صفوف "delay" المعلّقة في outbox ليست بحد ذاتها دليلاً على تأخير عالق أو فقدان؛ أظهر الفحص اللاحق أنها آثار مقصودة مرتبطة بتشغيلات مكتملة. ولا يُعتمد أي حد زمني أو تنظيف لهذه الصفوف دون أدلة مستقلة.

قراءة الإنتاج كانت SELECT فقط، واستُخدم "pg_get_functiondef" لقراءة تعريفات الدوال المطبَّقة فعلاً. لم تُنفذ كتابات على قاعدة البيانات أو عمليات إرسال أو تغييرات إنتاجية.

تنبيه خصوصية: أحد استعلامات تفصيل الرسائل غير المُطالَب بها أرجع حقل "wa_chat_id" في ناتج الأداة، وظهرت فيه أرقام هاتف لثلاثة صفوف WhatsApp. لم تُنقل هذه الأرقام إلى التقرير، وتوقف استخدام هذا النوع من الاستعلام. لا يتضمن هذا التقرير أي معرّفات شخصية أو أرقام هواتف.

## A. مخططات دورة الحياة

**التأخير (delay)**
```

خطوة تُخطَّط (planUntilWait) ← أثر kind='delay' + run: sleeping, wake_at
← flow_commit_run_step (SQL حي: إدخال outbox ON CONFLICT DO NOTHING + تحديث run في معاملة واحدة)
cron كل دقيقة ← flow-runtime-worker (index.ts:38-56، mode="tick")
← flow_lease_due_runs (SQL حي: run_status='sleeping' AND wake_at<=now() AND لا lease ساري، SKIP LOCKED، lease دقيقتان)
← فحوص الأهلية index.ts:92-186 ← planUntilWait (202) ← flow_commit_run_step مع lease_token (232)
← النتيجة: completed/sleeping/... + حذف الـ lease
صف delay في outbox يبقى pending (لا يقرؤه أحد؛ عامل outbox يختار message/question/message_image فقط: index.ts:99,111,126)

```

**uncertain**
```

reserve (flow_reserve_outbox_delivery: attempts PK + ON CONFLICT DO NOTHING + lease دقيقتان)
← send إلى Meta (executeOnce.ts:19)
├ 2xx + MID ← confirmed ← charge_pending ← persistAndBill ← settled   (executeOnce.ts:31-36)
├ استثناء أو 2xx بلا MID ← uncertain                                    (executeOnce.ts:20-30)
├ 4xx كود 100 (نص) ← rejected ← dead_letter                             (flow_fail_outbox_delivery)
└ عامل مات: leased منتهٍ + 13 دقيقة ← uncertain (leaseRecovery.ts:35)
uncertain: لا مسار تلقائي يغيّرها (flow_finish_outbox_delivery يعمل فقط حين تكون leased)

```

**الوارد**
```

Meta ← milan-api webhook ← persistInboundOnce (فهرس فريد idx_messages_wa_message_id)  index.ts:2101
← routeInbound ← claim (automation_message_claims) ← flowDurableIngress ← claimAndStart
← flow_claim_begin_durable_run (معاملة واحدة: claim+supersede+begin)  flowDurableIngress.ts:731-800
فرع الفشل: غموض ← محاولة ثانية ← "retry" ← 503 ← إعادة تسليم Meta (index.ts:3540)

```

**طبقات إعادة المحاولة**
```

Meta→gateway:  messages.wa_message_id (فهرس فريد جزئي)
gateway→ingress: automation_message_claims UNIQUE(tenant,account,platform,provider_event_id) + UNIQUE(inbound_message_id)
ingress→runtime: automation_flow_runs UNIQUE(tenant,account,platform,provider_event_id)
runtime→outbox:  automation_flow_outbox UNIQUE(tenant,idempotency_key)، UNIQUE(tenant,outgoing_message_id)
outbox→Meta:    automation_flow_delivery_attempts PK(tenant,outbox_id)، UNIQUE(tenant,outgoing_message_id)

```

## B. جدول النتائج

| المجال | النتيجة | الحالة | الدليل | الناقص |
|---|---|---|---|---|
| ازدواج الإرسال (مسار Flow) | حجز مرة واحدة: ON CONFLICT DO NOTHING على attempts يجعل الحجز الثاني false | SAFE | flow_reserve_outbox_delivery (حي)، executeOnce.ts:14-37 | — |
| تقدّم الخطوة | معاملة واحدة ذرّية مع expect_step وexpect_status وFOR UPDATE وفحص الـ lease | SAFE | flow_commit_run_step (حي) | — |
| إعادة الإيقاظ بعد توقف | تُعاد عبر wake_at<=now() عند عودة العامل | SAFE (اكتشاف) | flow_lease_due_runs (حي) | — |
| إرسال متأخر بعد توقف طويل | مدّة غير محدودة ما لم يُضبط FLOW_WAKE_MAX_OVERDUE_MINUTES | RISK / قيمتها UNKNOWN | overdueGuard.ts:5-29 يصف الحالة، الافتراضي OFF | قيمة السر |
| انهيار قبل التقدّم | محاولتان إضافيتان ثم lease_exhausted يلغي التشغيل | RISK (رسالة تضيع) | flow_lease_due_runs (حي، attempts>3) | — |
| صفوف delay المعلّقة | علامات خاملة لتشغيلات مكتملة، لا تُنظَّف | SAFE (وظيفياً)، تراكم | انظر Q2 | — |
| منصة الإيقاظ | SQL يؤجّر WhatsApp/Facebook، والعامل يرفض غير Instagram فتُلغى بعد المحاولات | RISK كامن | eligibility.ts:244، index.ts:185، SQL lease_due_runs | غير قابل للوصول اليوم لأن التفعيل المتقدم Instagram فقط |
| حالة uncertain | لا مسار تلقائي، المراجعة بشرية فقط | RISK | flow_finish_outbox_delivery (حي) | سياسة صريحة |
| تأكيد وصول المستلم | غير مُثبَت: flow_meta_delivery_receipts فارغ | UNKNOWN | index.ts:3170 | قيمة FLOW_META_RECEIPTS_ENABLED |
| انهيار بين إدراج الوارد والمطالبة | إعادة تسليم Meta تُتجاهل كـduplicate فلا ردّ | RISK / مؤكد من الكود | index.ts:2118-2125، inboundRoutingRetry.ts:110-113 | الاسترداد معطّل ولا cron |
| استرداد الوارد | موجود في الكود (inbound_recovery_tick)، افتراضياً OFF، لا مستأجر مُشترَك، لا cron | RISK | inboundRecovery.ts:86-93، automation_inbound_recovery_tenants = 0 صف | — |
| وارد بلا مطالبة | 10 رسائل عمرها >10 دقائق بلا claim؛ 4 منها بعد بدء نظام الـ claims (3 Instagram يوم 11-03، 1 WhatsApp يوم 11-16) | INCONCLUSIVE | استعلام تجميعي | سجلات سبب كل حالة |
| cron | مهمتان كل دقيقة، 44,366 تشغيلاً، 0 فشل | UNKNOWN لحالة HTTP الفعلية | cron.job_run_details يسجّل الإرسال لا الاستجابة | net._http_response لا يحتفظ إلا بـ4 صفوف قديمة |
| الاختبارات | 162 ناجحاً من 162 (13 ملفاً) | SAFE (محلي) | node --test | اختبارات SQL وE2E غير مُشغَّلة |

## C. أجوبة Q1 إلى Q5

**Q1: عامل التشغيل.** نوع المهمة الوحيد mode:"tick" (index.ts:55)، وأي قيمة أخرى تُرفض بـ400. البوابات: التوثيق (41)، FLOW_WORKERS_OPERATOR_RELEASE (45)، FLOW_DURABLE_SCHEDULER_ENABLED (49)، المفتاح العام (57-59). الخطوات: كنس الانتظار (62)، تأجير 20 تشغيلاً كحد أقصى (23، 66)، إعادة فحص الأهلية لكل تشغيل (92-186)، التخطيط (202)، الالتزام الذرّي (232). العامل لا يرسل شيئاً (sends:0، السطر 251).
- انهيار منتصف التشغيل: يمرّ الـ lease (دقيقتان)، ثم يُعاد تأجيره، ثم يُلغى بعد ثلاث محاولات بـlease_exhausted.
- التسليم المزدوج: لا ينفّذ مرتين، لأن التأجير يتطلب expires_at<=now()، والالتزام يتطلب رمز الـ lease نفسه والخطوة والحالة المتوقعة. الحكم: SAFE للتكرار، وRISK لضياع الرسالة عند استنفاد المحاولات.

**Q2: دورة delay.** صف delay يُدرَج مع تحويل التشغيل إلى sleeping في flow_commit_run_step (SQL حي). الإيقاظ لـInstagram فقط (eligibility.ts:244). الصفوف العشرون المعلّقة: INTENDED كما نُفِّذ. الدليل: كل صف يعود لتشغيل مكتمل (20 تشغيلاً مختلفاً، step_count=3، wake_at فارغ، صفر leases)، وعامل outbox لا يختار نوع delay أصلاً. لا يوجد تأخير عالق، لكن لا يوجد من يُنظّف هذه العلامات، فهي تتراكم.
- السيناريوهات:
  1. التوقف قبل الموعد: لا أثر، يُكتشف بعد العودة.
  2. بعد الموعد وقبل المطالبة: يُكتشف بالاستعلام، ويُرسل متأخراً بلا حدّ ما لم يُضبط الحد الأقصى للتأخر. لا تكرار ولا فقد.
  3. بعد التأجير وقبل التقدّم: ينتهي الـ lease، وبعد ثلاث محاولات يُلغى. لا تكرار، وقد تضيع الرسالة.
  4. بعد التقدّم: لا توجد خطوة تأكيد منفصلة، فالمعاملة ذرّية (الأثر والتقدّم وحذف الـ lease معاً). لا تنفيذ مزدوج لأن الخطوة المتوقعة لن تطابق بعد التقدّم.
  5. عدّة تشغيلات متأخرة: تُستنزف 20 تشغيلاً في الدقيقة ومرتبة بـwake_at. بلا حد التأخر ستخرج كلها متأخرة. الترتيب ليس عادلاً بين المستأجرين.

**Q3: uncertain.** تنتج من أي استثناء أثناء الإرسال، أو 2xx بلا MID، أو lease متروك أكثر من 15 دقيقة. settled بعد 2xx مع MID وحفظ الرسالة والخصم. cancelled فقط للصفوف pending/retry_wait عبر flow_cancel_run. لا مسار تلقائي يحلّ uncertain؛ flow-delivery-review يعرضها للمراجعة فقط (review.ts:13,126)، ولم أقرأ مسار تحويلها إلى "resolved" (UNKNOWN).
- الصف القديم: attempts=1، uncertain_at بعد 61 ثانية من إنشاء الصف (2026-11-15)، بلا MID، بلا failure_class ولا أكواد خطأ، ولا رسالة محفوظة في messages، ولا إيصالات.
- الإرسال التلقائي: NO. لا نعرف إن وصلت الرسالة، وإرسال Meta غير مُعرَّف بمفتاح عدم تكرار. الكود نفسه يمنعه (الحجز الثاني مستحيل).
- المستويات الأربعة:
  - (1) استُلم داخل Gateway: delivery_attempts.status='attempting' والصف leased (يثبت الحجز لا الإرسال).
  - (2) أُرسل إلى Meta: لا عمود منفصل، لا يمكن إثباته.
  - (3) إقرار Meta (2xx + MID): delivery_attempts.status='confirmed' وprovider_message_id وconfirmed_at وoutbox.provider_message_id. تنبيه: outbox.delivered_at يُضبط هنا، واسمه مضلِّل.
  - (4) وصول المستلم: لا يُثبَت الآن (flow_meta_delivery_receipts = 0 صف).

**Q4: استرداد الوارد.** موجود في الكود فقط: inbound_recovery_tick يتطلب FLOW_INBOUND_RECOVERY_ENABLED=true وفتح بوابة العمال وتسجيل مستأجر، ولا مستأجر مسجَّل ولا cron. البديل اليوم هو إعادة تسليم Meta بعد 503، وهو يعمل لحالة "الحالة غير معروفة" فقط. حين يُحفظ الوارد ثم يموت المعالج، تُعاد الرسالة من Meta وتُتجاهل كمكرر (index.ts:2118-2125)، وصرّح كاتب الكود بذلك: "recovered only by the opt-in sweeper" (inboundRoutingRetry.ts:110). إذا نجح الـ claim وفشل الاستدعاء الغامض بعد محاولتين يُعاد 503 (flowDurableIngress.ts:731-800). الـ claim نفسه ينعكس تلقائياً إن رُفض البدء. الحكم: فجوة حقيقية لحدث الوارد المحفوظ بلا مالك.

**Q5: عدم التكرار.** المفاتيح موثَّقة في المخطط (A) وكلها مفروضة بقيود فريدة في قاعدة البيانات. هل يُنتج التكرار رسالة زبون مكرّرة؟ NO في مسار Flow (الحجز الأحادي، وuncertain لا يُعاد إرساله). UNKNOWN لمسار ردّ الذكاء الاصطناعي القديم (processExclusiveEvent) لأنه خارج النطاق المحدد.
- سيناريو التكرار الوحيد المتبقي: إعادة إرسال يدوي من مشغّل لصف uncertain، وهو خارج الكود.

## D. مرشحات P0 (مواصفات فقط)

1. **ردّ ضائع عند انهيار ما بين الحفظ والـ claim.**
   - المشكلة: تُتجاهل إعادة التسليم كمكرر ولا يوجد استرداد مفعّل.
   - الإصلاح المطلوب: أحد مسارين، إمّا تفعيل مسح الاسترداد (يتطلب علماً وتسجيل المستأجر وجدولاً)، وإمّا إعادة معالجة المكرر حين لا يوجد claim.
   - الاعتماد: قرارك على الاتجاه، ثم أيّ اختبار SQL.
   - الخطر إن تُرك: رسائل عميل بلا ردّ دون أثر.
2. **سياسة صريحة لـuncertain.**
   - المشكلة: لا أحد يحلّها، وصف عمره 14 يوماً.
   - المطلوب: قرار بالمراجعة اليدوية وإغلاق الصف (مثلاً بالتحقق من صندوق Instagram للعميل).
   - الخطر إن تُرك: عدم معرفة إن وصل الردّ.
3. **لا حدّ أقصى لتأخر الإيقاظ.**
   - الإصلاح: التحقق من قيمة FLOW_WAKE_MAX_OVERDUE_MINUTES في البيئة، فضبطه علم مطلوب بشدة قبل أي توسع.
   - الخطر إن تُرك: رسائل تُرسل بعد ساعات أو أيام من توقف العامل.

كل ما عدا ذلك P1: عدم تناظر منصات الإيقاظ، وتنظيف علامات delay، وإيصالات Meta.

## E. المفحوص والمتروك

**قُرئ:** flow-runtime-worker/index.ts كاملاً، وeligibility.ts (الأجزاء اللازمة)، وoverdueGuard.ts، وflow-outbox-worker/index.ts (البوابات، الإرسال، الاستقرار)، وexecuteOnce.ts، وleaseRecovery.ts، وskipPolicy.ts (ثوابت فقط)، وmilan-api/flowDurableIngress.ts (claim والبدء)، وفي milan-api أيضاً inboundRecovery.ts وinboundRoutingRetry.ts وpersistInboundOnce.ts وindex.ts (مناطق الوارد). وقرأتُ flow-delivery-review (عرض فقط).
**من الإنتاج (SELECT):** الدوال الحية، والقيود الفريدة، وعدّادات runs/outbox/attempts/cron.job.
**الاختبارات:** شغّلتُ 13 ملفاً (162/162 ناجح) تتعلق بـ outbox والاسترداد والأهلية.

**استثناءات مبرَّرة من النطاق:** leaseRecovery.ts موجود في flow-outbox-worker لا flow-runtime-worker. وفتحتُ ملفات milan-api الأربعة لأن Q4 يتطلبها.

**تخطّيتُ:** productionGate.ts (لا تناقض)، وruntimeChain.ts، ومسار ردّ الذكاء الاصطناعي القديم، وجسم flow_claim_begin_durable_run (من تعليقاته فقط، فهو ASSUMPTION).

**الوصول اللازم لما بقي UNKNOWN:**
- قيم متغيرات البيئة (FLOW_WAKE_MAX_OVERDUE_MINUTES، FLOW_META_RECEIPTS_ENABLED، FLOW_INBOUND_RECOVERY_ENABLED).
- سجلات Edge Function لسبب فشل الصف uncertain وللرسائل الأربع بلا claim.
- net._http_response حديث لأكواد استجابة العمال.

## بوابة الانتقال

**Q3: مُغلق** (الإرسال التلقائي: NO، بدليل). **Q5: مُغلق لمسار Flow** (NO)، لكن جزءه المتعلق بمسار ردّ الذكاء الاصطناعي القديم UNKNOWN. بحسب قاعدتك، أتوقف هنا ولا أبدأ F-3 (اختبارات العزل) حتى تعيد تحديد نطاق Q5 أو تزوّدني بالأدلة الناقصة. لم أنفّذ أي إصلاح.
