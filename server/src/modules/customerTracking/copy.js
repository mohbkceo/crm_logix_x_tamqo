import { CUSTOMER_STAGES } from "../../../../shared/customerTracking.js";

// Customer wording in Arabic, French and English. Brands may replace the
// message of any stage in their tracking page settings.
const t = (ar, fr, en) => ({ ar, fr, en });

const STAGES = {
  RECEIVED: [
    t("استلمنا طلبك", "Commande reçue", "Order received"),
    t("وصلنا طلبك، وسنتواصل معك لتأكيده.", "Votre commande nous est bien parvenue. Nous la vérifions avec vous avant de commencer.", "Your order has reached us. We check it with you before we start."),
  ],
  CONFIRMED: [
    t("تم تأكيد الطلب", "Commande confirmée", "Order confirmed"),
    t("كل شيء مؤكد، وفريقنا يستعد للبدء.", "Tout est validé. Notre équipe s'apprête à commencer.", "Everything is approved. Our team is about to start."),
  ],
  PAYMENT: [
    t("تم التحقق من الدفع", "Paiement vérifié", "Payment verified"),
    t("تحققنا من الدفع، والخطوة التالية جارية.", "Votre paiement est vérifié. Nous passons à la suite.", "Your payment is verified. We are moving to the next step."),
  ],
  PREPARING: [
    t("قيد التحضير", "En préparation", "In preparation"),
    t("نعمل الآن على تحضير طلبك بعناية.", "Nous préparons votre commande avec soin.", "We are carefully preparing your order."),
  ],
  PRODUCTION: [
    t("قيد التصنيع", "En fabrication", "Being made"),
    t("طلبك في الورشة الآن ويُصنع خصيصًا لك.", "Votre commande est à l'atelier. Elle est fabriquée spécialement pour vous.", "Your order is in the workshop, being made especially for you."),
  ],
  REVIEW: [
    t("بانتظار موافقتك", "En attente de votre validation", "Waiting for your approval"),
    t("العمل جاهز للمراجعة. فريقنا بانتظار ردك.", "Le travail est prêt à être relu. Notre équipe attend votre retour.", "The work is ready to review. Our team is waiting for your feedback."),
  ],
  READY: [
    t("جاهز للشحن", "Prête à partir", "Ready to ship"),
    t("تم تغليف طلبك وهو بانتظار شركة التوصيل.", "Votre colis est emballé et attend le transporteur.", "Your parcel is packed and waiting for the carrier."),
  ],
  SHIPPED: [
    t("في الطريق", "En route", "On its way"),
    t("غادر طردك مع شركة التوصيل متجهًا نحو ولايتك.", "Votre colis a été remis au transporteur et voyage vers votre wilaya.", "Your parcel is with the carrier, travelling towards your region."),
  ],
  OUT_FOR_DELIVERY: [
    t("قيد التوصيل", "En cours de livraison", "Out for delivery"),
    t("طردك مع عون التوصيل. أبقِ هاتفك قريبًا منك.", "Votre colis est avec le livreur. Gardez votre téléphone à portée de main.", "Your parcel is with the courier. Keep your phone close."),
  ],
  DELIVERED: [
    t("تم التسليم", "Livrée", "Delivered"),
    t("وصل طلبك. شكرًا لثقتك، ونتمنى أن ينال إعجابك.", "Votre commande est arrivée. Merci de votre confiance, profitez-en bien.", "Your order has arrived. Thank you for your trust. Enjoy it."),
  ],
  ACTIVE: [
    t("تم التفعيل", "Activée", "Activated"),
    t("اشتراكك مفعّل ويمكنك استخدامه الآن.", "Votre abonnement est actif. Vous pouvez l'utiliser dès maintenant.", "Your subscription is active. You can use it now."),
  ],
  COMPLETED: [
    t("اكتمل الطلب", "Terminée", "Completed"),
    t("انتهى العمل على طلبك. شكرًا لثقتك.", "Votre commande est terminée. Merci de votre confiance.", "Your order is complete. Thank you for your trust."),
  ],
  FAILED_DELIVERY: [
    t("تعذّر التسليم", "Livraison non aboutie", "Delivery not completed"),
    t("لم يتمكن عون التوصيل من تسليم طردك. تواصل معنا لنرتب محاولة جديدة.", "Le livreur n'a pas pu vous remettre le colis. Contactez-nous pour organiser une nouvelle tentative.", "The courier could not hand over your parcel. Contact us to arrange another attempt."),
  ],
  RETURNING: [
    t("الطرد في طريق العودة", "Colis en retour", "Parcel on its way back"),
    t("طردك عائد إلينا. تواصل معنا إذا كنت لا تزال ترغب في استلامه.", "Votre colis revient vers nous. Contactez-nous si vous souhaitez toujours le recevoir.", "Your parcel is coming back to us. Contact us if you would still like to receive it."),
  ],
  RETURNED: [
    t("عاد الطرد إلينا", "Colis retourné", "Parcel returned"),
    t("عاد طردك إلينا. تواصل معنا لمعرفة الخيارات المتاحة.", "Votre colis nous est revenu. Contactez-nous pour voir ce que nous pouvons faire.", "Your parcel is back with us. Contact us to see what we can do."),
  ],
  CANCELLED: [
    t("أُلغي الطلب", "Commande annulée", "Order cancelled"),
    t("تم إلغاء هذا الطلب. تواصل معنا إذا كان لديك أي سؤال.", "Cette commande a été annulée. Contactez-nous pour toute question.", "This order was cancelled. Contact us if you have any question."),
  ],
};
// Work that is not a parcel is described differently.
const BY_KIND = {
  CUSTOM: {
    PREPARING: [
      t("قيد التصميم والتحضير", "En création", "In the studio"),
      t("نحضّر تصميمك الآن قبل إرساله إلى الورشة.", "Nous préparons votre création avant de l'envoyer à l'atelier.", "We are preparing your design before it goes to the workshop."),
    ],
  },
  SUBSCRIPTION: {
    PREPARING: [
      t("قيد التفعيل", "Activation en cours", "Being activated"),
      t("نجهّز اشتراكك الآن.", "Nous mettons votre abonnement en place.", "We are setting up your subscription."),
    ],
  },
  SERVICE: {
    PREPARING: [
      t("العمل جارٍ", "En cours de réalisation", "In progress"),
      t("فريقنا يعمل على طلبك الآن.", "Notre équipe travaille sur votre commande.", "Our team is working on your order."),
    ],
  },
};
const PICKUP = {
  OUT_FOR_DELIVERY: t("طردك في مرحلته الأخيرة نحو مكتب الاستلام. أبقِ هاتفك قريبًا منك.", "Votre colis est dans sa dernière étape vers le point de retrait. Gardez votre téléphone à portée de main.", "Your parcel is on its last leg to the pickup office. Keep your phone close."),
};

export function stageCopy(key, lang, { kind, pickup = false, messages = [] } = {}) {
  const [label, message] = BY_KIND[kind]?.[key] || STAGES[key];
  const custom = messages.find((m) => m.stage === key)?.[lang];
  return { label: label[lang], message: custom || (pickup && PICKUP[key]?.[lang]) || message[lang] };
}
export const defaultMessages = () =>
  Object.fromEntries([...CUSTOMER_STAGES, "FAILED_DELIVERY", "RETURNING", "RETURNED", "CANCELLED"].map((k) => [k, STAGES[k][1]]));

const UI = {
  title: t("تتبع طلبك", "Suivi de votre commande", "Track your order"),
  order: t("الطلب", "Commande", "Order"),
  language: t("اللغة", "Langue", "Language"),
  help: t("تحتاج مساعدة؟", "Besoin d'aide ?", "Need help?"),
  contactUs: t("تواصل معنا", "Nous contacter", "Contact us"),
  call: t("اتصال", "Appeler", "Call"),
  whatsapp: t("واتساب", "WhatsApp", "WhatsApp"),
  website: t("الموقع", "Site web", "Website"),
  email: t("البريد الإلكتروني", "E-mail", "Email"),
  lastUpdate: t("آخر تحديث", "Dernière mise à jour", "Last update"),
  carrierChecked: t("تم التحقق لدى شركة التوصيل", "Vérifié auprès du transporteur", "Checked with the carrier"),
  journey: t("رحلة طلبك", "Le voyage de votre commande", "Your order's journey"),
  done: t("تمت", "Terminé", "Done"),
  now: t("الآن", "Maintenant", "Now"),
  next: t("لاحقًا", "À venir", "Next"),
  illustration: t("رسم يوضّح مرحلة طلبك، وليس موقعًا جغرافيًا مباشرًا.", "Cette illustration montre l'étape de votre commande, pas une position GPS en direct.", "This illustration shows your order's stage, not a live GPS position."),
  illustrationDigital: t("رسم يوضّح مرحلة طلبك.", "Cette illustration montre l'étape de votre commande.", "This illustration shows your order's stage."),
  delivery: t("معلومات التوصيل", "Livraison", "Delivery"),
  customer: t("معلوماتك", "Vos informations", "Your details"),
  name: t("الاسم", "Nom", "Name"),
  phone: t("الهاتف", "Téléphone", "Phone"),
  phone2: t("هاتف ثانٍ", "Second téléphone", "Second phone"),
  wilaya: t("الولاية", "Wilaya", "Wilaya"),
  commune: t("البلدية", "Commune", "Commune"),
  address: t("العنوان", "Adresse", "Address"),
  method: t("طريقة التوصيل", "Mode de livraison", "Delivery method"),
  HOME: t("إلى المنزل", "À domicile", "Home delivery"),
  STOP_DESK: t("الاستلام من المكتب", "Retrait au bureau", "Pickup at the office"),
  office: t("مكتب الاستلام", "Bureau de retrait", "Pickup office"),
  agency: t("شركة التوصيل", "Transporteur", "Carrier"),
  tracking: t("رقم التتبع", "Numéro de suivi", "Tracking number"),
  hidden: t("مخفي", "Masqué", "Hidden"),
  unlockTitle: t("إظهار كل المعلومات", "Afficher toutes les informations", "Show all details"),
  unlockText: t("أدخل آخر 4 أرقام من هاتف الطلب لعرض الاسم والهاتف والعنوان كاملة.", "Saisissez les 4 derniers chiffres du téléphone de la commande pour afficher le nom, les numéros et l'adresse.", "Enter the last 4 digits of the order's phone number to show the full name, numbers and address."),
  unlockLabel: t("آخر 4 أرقام من الهاتف", "4 derniers chiffres du téléphone", "Last 4 digits of the phone"),
  unlock: t("إظهار", "Afficher", "Show"),
  unlockFailed: t("هذه الأرقام لا تطابق هاتف الطلب. تحقق منها وأعد المحاولة.", "Ces chiffres ne correspondent pas au téléphone de la commande. Vérifiez et réessayez.", "These digits do not match the order's phone. Check them and try again."),
  unlockLocked: t("محاولات كثيرة غير صحيحة. أعد المحاولة بعد 30 دقيقة.", "Trop d'essais incorrects. Réessayez dans 30 minutes.", "Too many incorrect attempts. Try again in 30 minutes."),
  products: t("طلبك", "Votre commande", "Your order"),
  quantity: t("الكمية", "Quantité", "Quantity"),
  subtotal: t("المنتجات", "Produits", "Products"),
  deliveryFee: t("التوصيل", "Livraison", "Delivery"),
  free: t("مجاني", "Offerte", "Free"),
  total: t("المجموع", "Total", "Total"),
  paid: t("المدفوع", "Déjà payé", "Already paid"),
  remaining: t("المتبقي للدفع", "Reste à payer", "Left to pay"),
  photos: t("صور طلبك", "Photos de votre commande", "Photos of your order"),
  adLabel: t("إعلان", "Publicité", "Sponsored"),
  ads: t("عروض قد تهمك", "À découvrir", "You may also like"),
  privacy: t("الخصوصية", "Confidentialité", "Privacy"),
  privacyNote: t("هذه الصفحة خاصة بطلبك. لا تشارك الرابط إلا مع من تثق به.", "Cette page est propre à votre commande. Ne partagez le lien qu'avec des personnes de confiance.", "This page is private to your order. Share the link only with people you trust."),
  skip: t("انتقل إلى معلومات الطلب", "Aller aux informations de la commande", "Skip to the order details"),
  unavailableTitle: t("هذا الرابط غير متاح", "Ce lien n'est pas disponible", "This link is not available"),
  unavailableText: t("ربما تم تغيير الرابط أو إيقافه. اطلب رابطًا جديدًا من المتجر.", "Le lien a peut-être été remplacé ou désactivé. Demandez un nouveau lien au vendeur.", "The link may have been replaced or turned off. Ask the shop for a new one."),
  busyTitle: t("محاولات كثيرة", "Trop de demandes", "Too many requests"),
  busyText: t("انتظر دقيقة ثم أعد فتح الصفحة.", "Patientez une minute, puis rouvrez la page.", "Wait a minute, then open the page again."),
  preview: t("معاينة", "Aperçu", "Preview"),
};
export const uiText = (lang) => Object.fromEntries(Object.entries(UI).map(([k, v]) => [k, v[lang]]));

export const shareMessage = (lang, { name, brand, orderNumber, url }) =>
  ({
    ar: `مرحبًا ${name}، يمكنك متابعة طلبك ${orderNumber} من ${brand} خطوة بخطوة عبر هذا الرابط:\n${url}`,
    fr: `Bonjour ${name}, suivez votre commande ${orderNumber} chez ${brand} étape par étape :\n${url}`,
    en: `Hello ${name}, follow your ${brand} order ${orderNumber} step by step here:\n${url}`,
  })[lang];
