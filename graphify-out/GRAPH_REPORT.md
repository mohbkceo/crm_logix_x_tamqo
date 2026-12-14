# Graph Report - .  (2026-12-13)

## Corpus Check
- 228 files · ~404,750 words
- Verdict: corpus is large enough that graph structure adds value.

## Summary
- 1633 nodes · 5368 edges · 72 communities (68 shown, 4 thin omitted)
- Extraction: 99% EXTRACTED · 1% INFERRED · 0% AMBIGUOUS · INFERRED: 46 edges (avg confidence: 0.65)
- Token cost: 0 input · 0 output

## Community Hubs (Navigation)
- Community 0
- Community 1
- Community 2
- Community 3
- Community 4
- Community 5
- Community 6
- Community 7
- Community 8
- Community 9
- Community 10
- Community 11
- Community 12
- Community 13
- Community 14
- Community 15
- Community 16
- Community 17
- Community 18
- Community 19
- Community 20
- Community 21
- Community 22
- Community 23
- Community 24
- Community 25
- Community 26
- Community 27
- Community 28
- Community 29
- Community 30
- Community 31
- Community 32
- Community 33
- Community 34
- Community 35
- Community 36
- Community 37
- Community 38
- Community 39
- Community 40
- Community 41
- Community 42
- Community 43
- Community 44
- Community 45
- Community 46
- Community 47
- Community 48
- Community 49
- Community 50
- Community 51
- Community 52
- Community 53
- Community 54
- Community 55
- Community 56
- Community 57
- Community 58

## God Nodes (most connected - your core abstractions)
1. `assert()` - 149 edges
2. `can()` - 113 edges
3. `useApi()` - 69 edges
4. `P` - 54 edges
5. `audit()` - 53 edges
6. `Shipment` - 51 edges
7. `useUser()` - 46 edges
8. `transaction()` - 45 edges
9. `api()` - 42 edges
10. `objectId()` - 41 edges

## Surprising Connections (you probably didn't know these)
- `Tamqo × Logix Workspace Document` --semantically_similar_to--> `Tamqo × Logix Workspace`  [INFERRED] [semantically similar]
  client/index.html → README.md
- `fixtureApp()` --indirect_call--> `path()`  [INFERRED]
  server/test/abexWebhooks.test.js → landing-pages/nfc-plaques/scripts/render-page.mjs
- `send()` --indirect_call--> `path()`  [INFERRED]
  server/test/abexWebhooks.test.js → landing-pages/nfc-plaques/scripts/render-page.mjs
- `orderRead()` --calls--> `can()`  [EXTRACTED]
  server/src/routes/workspaceRoutes.js → shared/permissions.js
- `Main JSX Entrypoint` --conceptually_related_to--> `React Frontend`  [INFERRED]
  client/index.html → README.md

## Import Cycles
- None detected.

## Hyperedges (group relationships)
- **MERN Application Stack** — readme_react_frontend, readme_express_api, readme_mongodb_datastore [EXTRACTED 1.00]
- **Reliable Courier Creation Flow** — readme_automatic_courier_creation, readme_shipment_reservation, readme_uncertain_external_outcome, readme_shipment_reconciliation, readme_procolis_adapter [EXTRACTED 1.00]

## Communities (72 total, 4 thin omitted)

### Community 0 - "Community 0"
Cohesion: 0.05
Nodes (64): AbexClient, cachedCatalog(), failureCodes, fieldForLabel, headerValue(), httpStatus(), hubCache, providerTraceId() (+56 more)

### Community 1 - "Community 1"
Cohesion: 0.05
Nodes (50): UserContext, ConfigContext, Shell(), CommandMenu(), activePage(), admins, allPages, analyticsRead (+42 more)

### Community 2 - "Community 2"
Cohesion: 0.08
Nodes (50): dist, analyticsScope(), BUSINESS_SCOPE(), businessContext(), businessTypes(), orderContext(), orderScope(), ownOrAllScope() (+42 more)

### Community 3 - "Community 3"
Cohesion: 0.08
Nodes (40): courierCalls, errors, failedRequests, goto(), login(), output, reportPermissions, config (+32 more)

### Community 4 - "Community 4"
Cohesion: 0.08
Nodes (43): META, seen, track(), Checkout(), CustomerDetails(), Field(), fieldState(), messages (+35 more)

### Community 5 - "Community 5"
Cohesion: 0.04
Nodes (45): axios, bcryptjs, cloudinary, cookie-parser, cors, dotenv, express, express-rate-limit (+37 more)

### Community 6 - "Community 6"
Cohesion: 0.08
Nodes (35): authenticated(), identityInput, limit, options, requireAuth(), router, normalizeWhatsApp(), whatsAppUrl() (+27 more)

### Community 7 - "Community 7"
Cohesion: 0.08
Nodes (41): requireAnyBusiness(), requirePermission(), assert(), configModels, SettingLock, audit(), abexId, abexSettings (+33 more)

### Community 8 - "Community 8"
Cohesion: 0.05
Nodes (43): dependencies, lucide-react, react, react-dom, react-router-dom, recharts, devDependencies, tailwindcss (+35 more)

### Community 9 - "Community 9"
Cohesion: 0.04
Nodes (44): concurrently, eslint, @eslint/js, eslint-plugin-react-hooks, globals, mongodb-memory-server, devDependencies, concurrently (+36 more)

### Community 10 - "Community 10"
Cohesion: 0.11
Nodes (41): normalizePhone(), ImportBatch, ImportMapping, LogixProduct, TamqoPlan, mappingSchema, router, upload (+33 more)

### Community 11 - "Community 11"
Cohesion: 0.16
Nodes (31): dateInput(), number(), useDebounced(), entities, DataTable(), Empty(), ErrorBox(), Field() (+23 more)

### Community 12 - "Community 12"
Cohesion: 0.14
Nodes (35): TrackingIssue, issueAccess(), typeInput, pagination(), canManageIssueMedia(), COMPLETED_TRACKING_STATUSES, internalQueueFilter, lifecycleFilter() (+27 more)

### Community 13 - "Community 13"
Cohesion: 0.13
Nodes (28): Can(), Guard(), useUser(), Badge(), Panel(), DataManagement(), Integrations(), MediaStatus() (+20 more)

### Community 14 - "Community 14"
Cohesion: 0.08
Nodes (31): MENU, StatusDropdown(), accountId, AREA, assetId, findProfile(), hostname, id (+23 more)

### Community 15 - "Community 15"
Cohesion: 0.20
Nodes (32): orderBusinesses(), requireBusinesses(), canTransition(), actorOf(), assignConfirmation(), checkRevision(), closeUnconfirmed(), confirmByPhone() (+24 more)

### Community 16 - "Community 16"
Cohesion: 0.13
Nodes (32): NotificationOutbox, TelegramSetting, runMetaBatch(), autoOrderKey(), claimJob(), CRASH_RECOVERY_MS, enqueueAutoOrderReceived(), enqueueOrderCreated() (+24 more)

### Community 17 - "Community 17"
Cohesion: 0.14
Nodes (32): botStatus(), chatIdText(), handleCommand(), helpText(), parseCommand(), resolveTelegramUser(), ago(), autoOrderSummary() (+24 more)

### Community 18 - "Community 18"
Cohesion: 0.08
Nodes (27): api(), WorkspaceLayout(), App(), ErrorBoundary, Login(), AssetPicker(), BuiltinPage(), BusinessSettings() (+19 more)

### Community 19 - "Community 19"
Cohesion: 0.23
Nodes (31): date(), human(), money(), params(), useApi(), useConfig(), useBusiness(), Issues() (+23 more)

### Community 20 - "Community 20"
Cohesion: 0.11
Nodes (24): tracking(), creationDay(), creationPeriod(), deliveryViews, departments, IssueList(), itemCount(), localizedStatus() (+16 more)

### Community 21 - "Community 21"
Cohesion: 0.10
Nodes (23): AbexApiTraffic, abexWebhookRoutes, createAbexWebhookRouter(), backgroundIntervalMs(), retryAfterDate(), invalid(), verifyAbexWebhook(), acceptWebhook() (+15 more)

### Community 22 - "Community 22"
Cohesion: 0.13
Nodes (24): AppError, DeliveryAgency, DeliverySyncItem, DeliverySyncLock, DeliverySyncRun, rate, skipReasonsSchema, syncCounters (+16 more)

### Community 23 - "Community 23"
Cohesion: 0.13
Nodes (26): chatId, destinationFields, destinationInput, destinationPatch, manage, respond(), router, settingsInput (+18 more)

### Community 24 - "Community 24"
Cohesion: 0.16
Nodes (26): orderInput, Counter, Customer, Expense, OrderEvent, OrderSource, abexOrderSnapshot(), ensureReturnExpense() (+18 more)

### Community 25 - "Community 25"
Cohesion: 0.12
Nodes (24): cache, checkoutCatalog(), checkoutConfig(), checkoutDelivery(), CSP, htmlAttr(), jsonScript(), landingRoutes (+16 more)

### Community 26 - "Community 26"
Cohesion: 0.09
Nodes (27): Main JSX Entrypoint, React Root Mount, Tamqo × Logix Workspace Document, Atomic Order Numbering, Authentication and Session Security, Backend-authoritative Calculations, Business-scoped Revenue, Central Reporting Definitions (+19 more)

### Community 27 - "Community 27"
Cohesion: 0.09
Nodes (17): orders(), ShippingError(), emptyImages, MediaGallery(), OptionalImagePreview(), businesses, currentRequest, imageTypes (+9 more)

### Community 28 - "Community 28"
Cohesion: 0.17
Nodes (23): DeliverySyncSettings, deliverySyncRoutes, settingsSchema, syncStatus(), applyDeliverySyncSettings(), configure(), currentSettings(), getDeliverySchedulerState() (+15 more)

### Community 29 - "Community 29"
Cohesion: 0.11
Nodes (15): clearAbexCatalogCache(), abexCredentials, abexFixture(), abexHttpError(), abexHub(), abexIds, abexPage(), abexTime() (+7 more)

### Community 30 - "Community 30"
Cohesion: 0.15
Nodes (24): MetaEvent, diagnostics(), sendTestEvent(), backoff(), buildEvent(), claimEvent(), DEFAULT_GRAPH_VERSION, deliverEvent() (+16 more)

### Community 31 - "Community 31"
Cohesion: 0.21
Nodes (23): round(), addDirectSales(), average(), balanceBreakdown(), buildReport(), countStatus(), expenseSummary(), group() (+15 more)

### Community 32 - "Community 32"
Cohesion: 0.12
Nodes (18): BUSINESS, DELIVERY_TYPES, PAYMENT_METHODS, STATUSES, TERMINAL, TRANSITIONS, amount, id (+10 more)

### Community 33 - "Community 33"
Cohesion: 0.19
Nodes (18): DeliveryWebhookEvent, DeliveryWebhookWorker, abexWebhookAdapter, envelope, notificationSchema, supportedEventTypes, topic, claimFilter() (+10 more)

### Community 34 - "Community 34"
Cohesion: 0.23
Nodes (16): calculateFinancials(), canProviderTransition(), extractColis(), mapOrderToPackage(), parseCreationResult(), parsePackages(), sanitizeProviderData(), deliveryStatusMapping() (+8 more)

### Community 35 - "Community 35"
Cohesion: 0.14
Nodes (17): addDestination(), calls, command(), createViaApi(), employee(), formValue(), groupChat, handlers (+9 more)

### Community 36 - "Community 36"
Cohesion: 0.14
Nodes (16): app, mediaTimer, notificationWorker, server, stopWebhookProcessor, ensureWebhookIndexes(), schema, WEBHOOK_STATUSES (+8 more)

### Community 37 - "Community 37"
Cohesion: 0.15
Nodes (17): BUSINESS_TYPES, actorSchema, deliverySchema, destinationSchema, linkSchema, NOTIFICATION_EVENTS, outboxSchema, TelegramLinkCode (+9 more)

### Community 38 - "Community 38"
Cohesion: 0.13
Nodes (14): AutoOrders(), emptyFilters, EXECUTION_TONE, freshness(), MetaCard(), MORE_PERIODS, OutcomeDialog(), percent() (+6 more)

### Community 39 - "Community 39"
Cohesion: 0.16
Nodes (14): dateKey(), dayStart(), reportingRange(), baseFilter(), done(), FAILED, id, listFilter() (+6 more)

### Community 40 - "Community 40"
Cohesion: 0.16
Nodes (16): bootstrap(), cutoverAbexAgency(), migrate(), DeliveryRate, Wilaya, eventSchema, MetaSecret, pageSchema (+8 more)

### Community 41 - "Community 41"
Cohesion: 0.17
Nodes (14): IssueType, TrackingEvent, migrateTracking(), basePermissions, datedOrder(), filterNow, input(), order() (+6 more)

### Community 42 - "Community 42"
Cohesion: 0.18
Nodes (15): decryptCredentials(), encryptCredentials(), key(), authenticateIntake(), createIntakeOrder(), denied(), fieldError(), findPage() (+7 more)

### Community 43 - "Community 43"
Cohesion: 0.12
Nodes (10): dbPath, env, env, mongoPort, processes, uri, mongoPort, processes (+2 more)

### Community 44 - "Community 44"
Cohesion: 0.38
Nodes (3): Shipment, abexWriteNotProcessed(), DeliverySyncService

### Community 45 - "Community 45"
Cohesion: 0.23
Nodes (14): handleCallback(), parseCallback(), PATTERNS, ACTIONS, AUTO_PROMPTS, autoPromptKeyboard(), cancelConfirmKeyboard(), loadOrder() (+6 more)

### Community 46 - "Community 46"
Cohesion: 0.31
Nodes (12): backoff(), draftInput(), erpTag(), findExisting(), linked(), processShopifyOrder(), retryShopify(), sanitize() (+4 more)

### Community 47 - "Community 47"
Cohesion: 0.18
Nodes (10): MetaWorkspace, intakeRoutes, shopifyWebhookRoutes, touch(), editable(), publicMetaConfig(), tokenFor(), intakeReceipt() (+2 more)

### Community 48 - "Community 48"
Cohesion: 0.38
Nodes (9): TelegramUpdate, verifyWebhookSecret(), claimUpdate(), createTelegramWebhookRouter(), pick(), processUpdate(), runUpdateBatch(), sanitizeUpdate() (+1 more)

### Community 50 - "Community 50"
Cohesion: 0.39
Nodes (8): alt(), { campaign, ui }, escape(), media, path(), read(), section(), set()

### Community 51 - "Community 51"
Cohesion: 0.25
Nodes (7): CALLBACK_DATA_LIMIT, CAPTION_LIMIT, classifyTelegramFailure(), DESTINATION_ERRORS, MESSAGE_LIMIT, TelegramError, unwrap()

### Community 53 - "Community 53"
Cohesion: 0.40
Nodes (6): Automatic Courier Creation, Verified Delivery Status Mapping, ABEX / Procolis Adapter, Shipment Reconciliation, Shipment Attempt Reservation, Uncertain External Outcome

### Community 54 - "Community 54"
Cohesion: 0.40
Nodes (4): base, body, date, local

### Community 55 - "Community 55"
Cohesion: 0.40
Nodes (4): api, byRef, people, refs

### Community 56 - "Community 56"
Cohesion: 0.50
Nodes (3): employee(), signed(), submit()

## Knowledge Gaps
- **358 isolated node(s):** `name`, `version`, `private`, `type`, `dev` (+353 more)
  These have ≤1 connection - possible missing edges or undocumented components.
- **4 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `P` connect `Community 13` to `Community 1`, `Community 2`, `Community 3`, `Community 6`, `Community 7`, `Community 10`, `Community 11`, `Community 12`, `Community 14`, `Community 15`, `Community 17`, `Community 19`, `Community 20`, `Community 21`, `Community 23`, `Community 27`, `Community 28`, `Community 29`, `Community 31`, `Community 36`, `Community 38`, `Community 39`, `Community 41`?**
  _High betweenness centrality (0.131) - this node is a cross-community bridge._
- **Why does `can()` connect `Community 15` to `Community 1`, `Community 2`, `Community 38`, `Community 7`, `Community 39`, `Community 6`, `Community 11`, `Community 12`, `Community 13`, `Community 14`, `Community 17`, `Community 19`, `Community 20`, `Community 27`, `Community 31`?**
  _High betweenness centrality (0.104) - this node is a cross-community bridge._
- **Why does `assert()` connect `Community 7` to `Community 0`, `Community 2`, `Community 3`, `Community 6`, `Community 10`, `Community 12`, `Community 14`, `Community 15`, `Community 22`, `Community 23`, `Community 24`, `Community 28`, `Community 32`, `Community 34`, `Community 36`, `Community 39`, `Community 42`, `Community 44`, `Community 47`, `Community 49`?**
  _High betweenness centrality (0.088) - this node is a cross-community bridge._
- **What connects `name`, `version`, `private` to the rest of the system?**
  _358 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `Community 0` be split into smaller, more focused modules?**
  _Cohesion score 0.05393939393939394 - nodes in this community are weakly interconnected._
- **Should `Community 1` be split into smaller, more focused modules?**
  _Cohesion score 0.04608294930875576 - nodes in this community are weakly interconnected._
- **Should `Community 2` be split into smaller, more focused modules?**
  _Cohesion score 0.08032786885245902 - nodes in this community are weakly interconnected._