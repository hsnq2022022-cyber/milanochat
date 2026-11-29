> STATUS: INCOMPLETE — the copy was interrupted part-way through the answer to Q1 (section C). Missing sections: the rest of Q1; Q2, Q3, Q4, Q5; section D (P0 candidates); section E (inspected / skipped / access needed); the closing transition-gate paragraph. Sections present: the header summary, the privacy note, A (lifecycle diagrams), B (findings table), and the start of C/Q1. No summary has been substituted for the missing parts.
>
> Source: report as delivered in the session (task F-2, READ-ONLY). Copied without summarisation, up to the interruption point.

# تقرير F-2: تدقيق Runtime / Delivery / Recovery (قراءة فقط)

**الخلاصة:** المسار الأساسي للإرسال مصمَّم على قاعدة "مرة واحدة فقط أو لا شيء" (at-most-once). عند الشك لا يُعاد الإرسال أبداً، فالتكرار غير ممكن في كود Flow بحسب ما قرأته. الثمن أن الرسالة قد **تضيع بصمت** في أربع حالات مؤكدة بالدليل:
1. انهيار قبل المطالبة بحدث الوارد.
2. استنفاد محاولات الإيقاظ.
3. تنظيف الرسائل المعلّقة بعد 60 دقيقة.
4. حالة `uncertain`.

قراءة الإنتاج كانت `SELECT` فقط، واستعملتُ `pg_get_functiondef` لقراءة الدوال المطبَّقة فعلاً. لم أكتب أو أرسل أو أطلق أي شيء.

**تنبيه خصوصية:** أحد استعلاماتي لتفصيل الرسائل غير المُطالَب بها أرجع حقل `wa_chat_id` في ناتج الأداة. ظهرت فيه أرقام هاتف (بصيغة قديمة بلا بادئة) لثلاثة صفوف WhatsApp. لم أنقلها إلى التقرير، ولم أخزّنها في أي ملف، وأوقفت هذا النوع من الاستعلام. لا يوجد أثر خارج هذه الجلسة.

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
| ازدواج الإرسال (مسار Flow) | حجز مرة واحدة: `ON CONFLICT DO NOTHING` على `attempts` يجعل الحجز الثاني `false` | SAFE | `flow_reserve_outbox_delivery` (حي)، `executeOnce.ts:14-37` | — |
| تقدّم الخطوة | معاملة واحدة ذرّية مع `expect_step` و`expect_status` و`FOR UPDATE` وفحص الـ lease | SAFE | `flow_commit_run_step` (حي) | — |
| إعادة الإيقاظ بعد توقف | تُعاد عبر `wake_at<=now()` عند عودة العامل | SAFE (اكتشاف) | `flow_lease_due_runs` (حي) | — |
| إرسال متأخر بعد توقف طويل | مدّة غير محدودة ما لم يُضبط `FLOW_WAKE_MAX_OVERDUE_MINUTES` | RISK / قيمتها UNKNOWN | `overdueGuard.ts:5-29` يصف الحالة، الافتراضي OFF | قيمة السر |
| انهيار قبل التقدّم | محاولتان إضافيتان ثم `lease_exhausted` يلغي التشغيل | RISK (رسالة تضيع) | `flow_lease_due_runs` (حي، `attempts>3`) | — |
| صفوف `delay` المعلّقة | علامات خاملة لتشغيلات مكتملة، لا تُنظَّف | SAFE (وظيفياً)، تراكم | انظر Q2 | — |
| منصة الإيقاظ | SQL يؤجّر WhatsApp/Facebook، والعامل يرفض غير Instagram فتُلغى بعد المحاولات | RISK كامن | `eligibility.ts:244`، `index.ts:185`، SQL `lease_due_runs` | غير قابل للوصول اليوم لأن التفعيل المتقدم Instagram فقط |
| حالة `uncertain` | لا مسار تلقائي، المراجعة بشرية فقط | RISK | `flow_finish_outbox_delivery` (حي) | سياسة صريحة |
| تأكيد وصول المستلم | غير مُثبَت: `flow_meta_delivery_receipts` فارغ | UNKNOWN | `index.ts:3170` | قيمة `FLOW_META_RECEIPTS_ENABLED` |
| انهيار بين إدراج الوارد والمطالبة | إعادة تسليم Meta تُتجاهل كـ`duplicate` فلا ردّ | **RISK / مؤكد من الكود** | `index.ts:2118-2125`، `inboundRoutingRetry.ts:110-113` | الاسترداد معطّل ولا cron |
| استرداد الوارد | موجود في الكود (`inbound_recovery_tick`)، افتراضياً OFF، لا مستأجر مُشترَك، لا cron | RISK | `inboundRecovery.ts:86-93`، `automation_inbound_recovery_tenants` = 0 صف | — |
| وارد بلا مطالبة | 10 رسائل عمرها >10 دقائق بلا claim؛ 4 منها بعد بدء نظام الـ claims (3 Instagram يوم 11-03، 1 WhatsApp يوم 11-16) | INCONCLUSIVE | استعلام تجميعي | سجلات سبب كل حالة |
| cron | مهمتان كل دقيقة، 44,366 تشغيلاً، 0 فشل | UNKNOWN لحالة HTTP الفعلية | `cron.job_run_details` يسجّل الإرسال لا الاستجابة | `net._http_response` لا يحتفظ إلا بـ4 صفوف قديمة |
| الاختبارات | 162 ناجحاً من 162 (13 ملفاً) | SAFE (محلي) | `node --test` | اختبارات SQL وE2E غير مُشغَّلة |

## C. أجوبة Q1 إلى Q5

**Q1: عامل التشغيل.** نوع المهمة الوحيد `mode:"tick"` (`index.ts:55`)، وأي قيمة أخرى تُرفض بـ400. البوابات: التوثيق (41)، `FLOW_WORKERS_OPERATOR_RELEASE` (45)، `FLOW_DURABLE_SCHEDULER_ENABLED` (49)، المفتاح العام (57-59). الخطوات: كنس الانتظار (62)، تأجير 20 تشغيلاً كحد أقصى (23، 66)، إعادة فحص الأهلية لكل تشغيل (92-186)، التخطيط (202)، الالتزام الذرّي (232). العامل لا يرسل شيئاً (`sends:0`، السطر 251).
- **انهيار منتصف التشغيل:** يمرّ الـ lease (دقيقتان)، ثم يُعاد تأجيره، ثم يُلغى بعد ثلاث محاولات بـ`lease_exhausted`.
- **التسليم المزدوج:** لا ينفّذ مر