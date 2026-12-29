import { suggestedOrder, saveDraft } from "./telegramEntry";
import { can, P } from "../access";
import { useDebounced } from "../api";
import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, ChevronDown, Plus, Trash2 } from "lucide-react";
import { hasBusinessAccess, useUser } from "../access";
import { api, human, money, params, useApi, useConfig } from "../api";
import { ErrorBox, Field, Loading, Modal, ShippingError } from "../components";
import { OptionalImagePreview } from "../MediaGallery";
import { findAbexCommune } from "../../../shared/abexTerritories.js";
import { useBusiness } from "../app/providers/BusinessContext";

const businesses = ["TAMQO", "LOGIX"];
const currentRequest = { keepPreviousData: false };
const imageTypes = ["image/jpeg", "image/png", "image/webp"];
// Same limits as the server (cloudinaryStorage MAX_IMAGE_BYTES, six per order).
const MAX_ORDER_IMAGES = 6;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

// Uploads staged images one at a time: each successful upload increments the
// order revision, which the next request must present. A failed upload does
// not stop the remaining files; the current revision is re-read so the
// sequence can continue even if the failure was ambiguous.
async function uploadStagedImages(orderId, revision, staged) {
  const failed = [];
  let uploaded = 0;
  let current = revision;
  for (const { file } of staged) {
    try {
      const upload = new FormData();
      upload.append("image", file);
      upload.append("expectedRevision", current);
      const saved = await api(`/order-media/${orderId}`, {
        method: "POST",
        body: upload,
      });
      current = saved.revision;
      uploaded++;
    } catch (error) {
      failed.push({ name: file.name, message: error.message });
      try {
        current = (await api(`/order-media/${orderId}`)).revision;
      } catch {
        /* Keep the last known revision. */
      }
    }
  }
  return { uploaded, failed };
}

function initialForm(original, config) {
  const defaultSource =
    config.sources.find((source) => source.active && source.isDefault)?._id ||
    "";
  if (original)
    return {
      ...original,
      customer: {
        ...original.customer,
        name: original.customer?.name ?? "",
        phoneA: original.customer?.phoneA ?? "",
      },
      location: {
        ...original.location,
        wilayaId: original.location?.wilayaId ?? "",
        commune: original.location?.commune ?? "",
        address: original.location?.address ?? "",
      },
      sourceId: original.source?.id || defaultSource,
      deliveryCharged: null,
      items: original.items.map((item, index) => ({ ...item, _key: index })),
    };
  return {
    customer: { name: "", phoneA: "", phoneB: "" },
    location: { wilayaId: "", commune: "", address: "" },
    note: "",
    sourceId: defaultSource,
    items: [],
    delivery: { type: "HOME", exchange: false },
    deliveryCharged: null,
    payment: { method: "COD", amountPaidOnline: "" },
  };
}

function validPhone(value) {
  const digits = value
    .replace(/[\s().-]/g, "")
    .replace(/^(?:00(?=213)|\+)/, "");
  return value.length <= 30 && /^(?:0|213)[5-7]\d{8}$/.test(digits);
}

function validAmount(value) {
  const amount = Number(value);
  return (
    value !== "" &&
    amount >= 0 &&
    amount <= 1e10 &&
    Math.abs(amount * 100 - Math.round(amount * 100)) < 0.0001
  );
}

function OrderSection({ title, children, hidden }) {
  if (hidden) return null;
  return (
    <section className="order-entry-section">
      <h2>{title}</h2>
      {children}
    </section>
  );
}

function Disclosure({ label, initiallyOpen, children }) {
  const initialOpen = useRef(initiallyOpen).current;
  return (
    <details className="order-disclosure" open={initialOpen || undefined}>
      <summary>
        <ChevronDown size={16} aria-hidden="true" />
        {label}
      </summary>
      <div className="order-disclosure-fields">{children}</div>
    </details>
  );
}

function Retry({ children, onRetry }) {
  return (
    <div className="order-lookup-message">
      <span role="status">{children}</span>
      <button type="button" className="text-link" onClick={onRetry}>
        Retry
      </button>
    </div>
  );
}

function useKeyboardOpen() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    function update() {
      setOpen(
        viewport.scale === 1 && window.innerHeight - viewport.height > 120,
      );
    }
    viewport.addEventListener("resize", update);
    update();
    return () => viewport.removeEventListener("resize", update);
  }, []);
  return open;
}

function handleEntryKey(event) {
  const input = event.target;
  if (
    event.key !== "Enter" ||
    event.nativeEvent.isComposing ||
    !["text", "tel", "number"].includes(input.type)
  )
    return;
  event.preventDefault();
  if (input.enterKeyHint === "next") {
    const fields = [
      ...input
        .closest("section")
        .querySelectorAll(
          'input:is([type="tel"], [type="number"], :not([type]))',
        ),
    ];
    const next = fields
      .slice(fields.indexOf(input) + 1)
      .find(
        (field) =>
          !field.readOnly &&
          !field.disabled &&
          !field.closest("details:not([open])"),
      );
    if (next) {
      next.focus();
      return;
    }
  }
  input.blur();
}

export function OrderForm({ mini }) {
  const { id } = useParams();
  const order = useApi(id ? "/orders/" + id : null, currentRequest);
  if (id && !order.data)
    return order.error ? (
      <Retry onRetry={order.reload}>{order.error}</Retry>
    ) : (
      <Loading />
    );
  return (
    <OrderEditor
      mini={mini}
      key={id || "new"}
      original={id ? order.data : null}
    />
  );
}

function SavedPreview({ id, image }) {
  const [src, setSrc] = useState("");
  useEffect(() => {
    let active = true,
      url;
    api("/order-media/" + id + "/" + image._id, { asBlob: true })
      .then((blob) => {
        if (active) {
          url = URL.createObjectURL(blob);
          setSrc(url);
        }
      })
      .catch(() => {
        if (active) setSrc("error");
      });
    return () => {
      active = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [id, image._id]);
  return src === "error" ? (
    <small>Preview unavailable</small>
  ) : src ? (
    <img src={src} alt={image.category || "Reference"} />
  ) : null;
}
function OrderEditor({ original, mini }) {
  const user = useUser();
  const navigate = useNavigate();
  const routeLocation = useLocation();
  const { business: context } = useBusiness();
  const { data: config } = useConfig();
  const [form, setForm] = useState(
    () =>
      mini?.form ||
      suggestedOrder(initialForm(original, config), mini?.suggestion, config),
  );
  const [communeWilaya, setCommuneWilaya] = useState(form.location.wilayaId);
  const [keepSavedRate, setKeepSavedRate] = useState(Boolean(original));
  // Staged files: [{ key, file }], uploaded after the order is saved.
  const [optionalImages, setOptionalImages] = useState(mini?.images || []);
  const [step, setStep] = useState(1);
  const [result, setResult] = useState(null);
  const [draftRevision, setDraftRevision] = useState(mini?.revision);
  const [draftNotice, setDraftNotice] = useState("");
  const query = useDebounced(form.customer.phoneA || form.customer.name);
  const suggestions = useApi(
    mini &&
      !original &&
      can(user, P.customers.view) &&
      step === 1 &&
      query.length >= 4
      ? "/customers?" + params({ search: query, limit: 3 })
      : null,
    currentRequest,
  );
  const stagedKey = useRef(0);
  const [imageError, setImageError] = useState("");
  const [itemError, setItemError] = useState("");
  const [saveError, setSaveError] = useState("");
  const [saveErrorInfo, setSaveErrorInfo] = useState(null);
  const [attempted, setAttempted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [editDialog, setEditDialog] = useState(false);
  const [providerConfirmed, setProviderConfirmed] = useState(false);
  const [summaryOpen, setSummaryOpen] = useState(false);
  const keyboardOpen = useKeyboardOpen();
  const saving = useRef(false);
  const nextItemKey = useRef(
    Math.max(form.items.length, ...form.items.map((i) => Number(i._key) + 1)),
  );
  const formRef = useRef(null);
  const summaryRef = useRef(null);
  const saveErrorRef = useRef(null);
  const id = original?._id;
  const agencies = useApi("/delivery-agencies");
  const eligible = (agencies.data || []).filter(
    (agency) =>
      (agency.active || agency._id === form.delivery.agencyId) &&
      form.items.length > 0 &&
      form.items.every((item) => agency.businesses.includes(item.business)),
  );
  const agency = eligible.find(
    (candidate) => candidate._id === form.delivery.agencyId,
  );
  const { customer, location, delivery, payment, items } = form;
  const rates = useApi(
    agency && location.wilayaId
      ? "/delivery-agencies/" + agency._id + "/rates"
      : null,
    currentRequest,
  );
  const rate = rates.data?.find(
    (row) => row.wilayaId === location.wilayaId && row.active,
  );
  const agencyPrice =
    delivery.type === "HOME" ? rate?.homePrice : rate?.deskPrice;
  const savedRate =
    keepSavedRate &&
    original.delivery.agencyId === delivery.agencyId &&
    original.location?.wilayaId === location.wilayaId &&
    original.delivery.type === delivery.type
      ? original.deliveryCharged
      : null;
  const deliveryCost = form.deliveryCharged ?? savedRate ?? agencyPrice ?? "";
  const communePath =
    agency?.apiProvider === "ABEX" && location.wilayaId
      ? `/delivery-agencies/${agency._id}/communes?${params({
          wilayaId: location.wilayaId,
          deliveryType: delivery.type,
        })}`
      : null;
  const communeCatalog = useApi(communePath, currentRequest);
  const communes = communeCatalog.data?.communes ?? [];
  const communeMatchesWilaya =
    !communeWilaya || communeWilaya === location.wilayaId;
  const communeValue = communeMatchesWilaya ? location.commune : "";
  const selectedCommune = findAbexCommune(communes, communeValue);
  const communeLoading = Boolean(communePath && communeCatalog.loading);
  // ABEX stop-desk parcels are delivered to a pickup office (an ABEX hub).
  // Offices are listed only for that case, once the commune is known.
  const pickupOffice =
    agency?.apiProvider === "ABEX" && delivery.type === "STOP_DESK";
  const hubPath =
    pickupOffice && location.wilayaId && selectedCommune
      ? `/delivery-agencies/${agency._id}/pickup-hubs?${params({
          wilayaId: location.wilayaId,
          commune: selectedCommune.name,
        })}`
      : null;
  const hubCatalog = useApi(hubPath, currentRequest);
  const hubs = hubCatalog.data?.hubs ?? [];
  const hubsLoading = Boolean(hubPath && hubCatalog.loading);
  // The user's choice wins. Otherwise the office ABEX resolves for this
  // commune (its only office, or the administrator's mapping) is preselected.
  const selectedHub =
    hubs.find((hub) => hub.id === delivery.pickupHubId) ??
    hubs.find((hub) => hub.id === hubCatalog.data?.suggestedHubId);
  // Without a successful lookup, keep what the order already had.
  const pickupHubId = !pickupOffice
    ? null
    : hubCatalog.data
      ? (selectedHub?.id ?? null)
      : (delivery.pickupHubId ?? null);
  const pickupHubName = !pickupOffice
    ? null
    : hubCatalog.data
      ? (selectedHub?.name ?? null)
      : (delivery.pickupHubName ?? null);
  const parcelHubId =
    original?.delivery?.type === "STOP_DESK"
      ? original.delivery.pickupHubId || original.shipment?.pickupHubId || ""
      : "";
  const catalog = (business) =>
    business === "TAMQO" ? config.plans : config.products;
  const subtotals = Object.fromEntries(
    businesses.map((business) => [
      business,
      items.reduce(
        (total, item) =>
          item.business === business
            ? total + item.unitPrice * item.quantity
            : total,
        0,
      ),
    ]),
  );
  const total =
    Math.round(
      (subtotals.TAMQO + subtotals.LOGIX + Number(deliveryCost)) * 100,
    ) / 100;
  const paid =
    payment.method === "ONLINE"
      ? total
      : payment.method === "COD"
        ? 0
        : Number(payment.amountPaidOnline);
  const balance = Math.round((total - paid) * 100) / 100;
  const totalLabel =
    deliveryCost === "" && items.length ? "Total so far" : "Total";
  const existingImages = original?.images?.length || 0;
  const imageSlots = Math.max(0, MAX_ORDER_IMAGES - existingImages);
  const remainingSlots = Math.max(0, imageSlots - optionalImages.length);

  function set(key, value) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  function updateRoute(key, value) {
    setForm((current) => ({
      ...current,
      ...(key === "wilayaId"
        ? { location: { ...current.location, wilayaId: value } }
        : { delivery: { ...current.delivery, [key]: value } }),
    }));
  }

  function setCommune(value) {
    setCommuneWilaya(location.wilayaId);
    set("location", { ...location, commune: value });
  }

  function addItem(business) {
    const product = catalog(business).find((entry) => entry.active);
    if (!product) {
      setItemError(
        `Add an active ${business === "TAMQO" ? "plan" : "product"} in Settings first.`,
      );
      return;
    }
    if (items.length >= 50) {
      setItemError("An order can have up to 50 items.");
      return;
    }
    setItemError("");
    const item = {
      _key: nextItemKey.current++,
      business,
      catalogItemId: product._id,
      unitPrice: product.price,
      quantity: 1,
      isRenewal: false,
    };
    setForm((current) => ({ ...current, items: [...current.items, item] }));
  }

  function editItem(key, values) {
    setForm((current) => ({
      ...current,
      items: current.items.map((item) =>
        item._key === key ? { ...item, ...values } : item,
      ),
    }));
  }

  function removeItems(predicate) {
    setItemError("");
    setForm((current) => ({
      ...current,
      items: current.items.filter((item) => !predicate(item)),
    }));
  }

  function validate() {
    const errors = {};
    if (customer.name.trim().length < 2)
      errors.customerName = "Enter the customer's full name.";
    if (!customer.phoneA.trim())
      errors.phoneA = "Enter the customer's phone number.";
    else if (!validPhone(customer.phoneA))
      errors.phoneA =
        "Enter an Algerian mobile number starting with 05, 06 or 07.";
    if (customer.phoneB && !validPhone(customer.phoneB))
      errors.phoneB = "Enter a valid second phone number.";
    if (!items.length) errors.items = "Select a business to add an item.";
    for (const business of businesses) {
      for (const item of items.filter((entry) => entry.business === business)) {
        if (
          !catalog(business).some((entry) => entry._id === item.catalogItemId)
        )
          errors[`product-${item._key}`] = "Select a product or plan.";
        if (
          !Number.isInteger(Number(item.quantity)) ||
          item.quantity < 1 ||
          item.quantity > 10000
        )
          errors[`quantity-${item._key}`] =
            "Enter a whole quantity from 1 to 10,000.";
        if (!validAmount(item.unitPrice))
          errors[`price-${item._key}`] =
            "Enter a unit price with up to two decimals.";
      }
    }
    if (!form.sourceId) errors.sourceId = "Select an order source.";
    if (!agency)
      errors.agencyId = agencies.loading
        ? "Wait for delivery agencies to load."
        : "Select a delivery agency that serves every item.";
    if (!location.wilayaId) errors.wilayaId = "Select a Wilaya.";
    if (communeLoading) errors.commune = "Wait for ABEX communes to load.";
    else if (communes.length && !selectedCommune)
      errors.commune = "Select a commune for this Wilaya.";
    else if (!communeValue.trim())
      errors.commune = "Enter the delivery commune.";
    if (hubPath) {
      if (hubsLoading)
        errors.pickupHubId = "Wait for ABEX pickup offices to load.";
      else if (hubCatalog.data && !hubs.length)
        errors.pickupHubId =
          "ABEX has no pickup office for this destination. Choose another commune or switch to home delivery.";
      else if (hubs.length && !selectedHub)
        errors.pickupHubId = "Choose the ABEX pickup office.";
    }
    if (location.address.trim().length < 3)
      errors.address = "Enter the delivery address.";
    if (!validAmount(deliveryCost))
      errors.deliveryCost =
        deliveryCost === "" && rates.loading
          ? "Wait for the rate or enter a delivery cost."
          : "Enter a delivery cost with up to two decimals.";
    if (total > 1e10)
      errors.deliveryCost = "The order total exceeds the supported amount.";
    if (
      payment.method === "MIXED" &&
      (!validAmount(payment.amountPaidOnline) || paid <= 0 || paid >= total)
    )
      errors.amountPaid =
        "Enter an amount greater than zero and less than the order total.";
    return errors;
  }

  function stepErrors() {
    const all = validate();
    if (!mini || step === 3) return all;
    return Object.fromEntries(
      Object.entries(all).filter(([key]) =>
        step === 1
          ? [
              "customerName",
              "phoneA",
              "phoneB",
              "wilayaId",
              "commune",
              "address",
            ].includes(key)
          : /^(items|product-|quantity-|price-|sourceId)/.test(key),
      ),
    );
  }
  const errors = attempted ? stepErrors() : {};
  const invalidFields = Object.entries(errors);

  function focusField(name) {
    const field = formRef.current?.querySelector(`[name="${name}"]`);
    const details = field?.closest("details");
    if (details) details.open = true;
    if (field?.disabled) {
      field.closest(".field")?.scrollIntoView({ block: "center" });
    } else {
      field?.focus({ preventScroll: true });
      field?.scrollIntoView({ block: "center" });
    }
  }

  function chooseImages(event) {
    const files = Array.from(event.target.files);
    // Reset so the same file can be picked again after it was removed.
    event.target.value = "";
    if (!files.length) return;
    const problems = [];
    const accepted = [];
    let free = remainingSlots;
    for (const file of files) {
      if (!imageTypes.includes(file.type))
        problems.push(
          `${file.name}: only JPEG, PNG or WebP images are supported.`,
        );
      else if (file.size > MAX_IMAGE_BYTES)
        problems.push(`${file.name}: larger than 5 MB.`);
      else if (
        optionalImages.some(
          (staged) =>
            staged.file.name === file.name &&
            staged.file.size === file.size &&
            staged.file.lastModified === file.lastModified,
        )
      )
        problems.push(`${file.name}: already selected.`);
      else if (free <= 0)
        problems.push(
          `${file.name}: not added, an order can have up to ${MAX_ORDER_IMAGES} images.`,
        );
      else {
        accepted.push({ key: `${Date.now()}-${stagedKey.current++}`, file });
        free--;
      }
    }
    setImageError(problems.join(" "));
    // Append to the staged selection; earlier picks are kept.
    if (accepted.length)
      setOptionalImages((current) => [...current, ...accepted]);
  }

  function removeStagedImage(key) {
    setOptionalImages((current) => current.filter((item) => item.key !== key));
    setImageError("");
  }
  function courierFields(value, current = false) {
    return JSON.stringify({
      customer: [
        value.customer?.name,
        value.customer?.phoneA,
        value.customer?.phoneB || "",
      ],
      location: [
        current
          ? config.wilayas.find(
              (wilaya) => wilaya._id === value.location.wilayaId,
            )?.agencyId || value.location.agencyId
          : value.location?.agencyId,
        value.location?.commune,
        value.location?.address,
      ],
      source: current
        ? config.sources.find((source) => source._id === value.sourceId)
            ?.name || value.source?.name
        : value.source?.name,
      note: value.note || "",
      delivery: [
        value.delivery.type,
        Boolean(value.delivery.exchange),
        // Compared only when the office of the existing parcel is known.
        parcelHubId ? (current ? pickupHubId || "" : parcelHubId) : "",
      ],
      collect: current ? balance : value.payment.amountToCollect,
      products: value.items.map((item) => [
        current
          ? [...config.plans, ...config.products].find(
              (entry) => entry._id === item.catalogItemId,
            )?.name || item.name
          : item.name,
        current ? Number(item.quantity) : item.quantity,
      ]),
    });
  }

  const agencyChange = Boolean(
    original?.shipment && original.delivery.agencyId !== delivery.agencyId,
  );
  const manualProviderStep = agencyChange
    ? !original?.deliveryAgency?.capabilities?.deleteShipment ||
      original?.deliveryAgency?.integrationType === "MANUAL"
    : original?.deliveryAgency?.integrationType === "API" &&
      !original?.deliveryAgency?.capabilities?.updateShipment;

  async function persist() {
    const d = await saveDraft(
      api,
      { ...mini, revision: draftRevision },
      form,
      optionalImages,
    );
    setDraftRevision(d.revision);
    return d.revision;
  }
  async function keepDraft() {
    setBusy(true);
    setSaveError("");
    try {
      await persist();
      setDraftNotice("Draft saved. Reopen New order in the bot to continue.");
    } catch (error) {
      setSaveError(error.message);
    } finally {
      setBusy(false);
    }
  }
  async function save(confirmation) {
    if (saving.current) return;
    saving.current = true;
    setBusy(true);
    setSaveError("");
    setSaveErrorInfo(null);
    try {
      const draft =
        mini && !id ? { draftId: mini.id, draftRevision: await persist() } : {};
      const order = await api(id ? `/orders/${id}` : "/orders", {
        method: id ? "PATCH" : "POST",
        body: {
          ...form,
          ...confirmation,
          ...draft,
          delivery: { ...delivery, pickupHubId, pickupHubName },
          items: items.map(({ _key, ...item }) => ({
            ...item,
            quantity: Number(item.quantity),
            unitPrice: Number(item.unitPrice),
          })),
          deliveryCharged: Number(deliveryCost),
          payment: { method: payment.method, amountPaidOnline: paid },
          // Lets the Telegram notification wait for the images uploaded below.
          ...(id ? {} : { notificationImageCount: optionalImages.length }),
        },
      });
      let imageWarning = "";
      if ((!mini || id) && optionalImages.length) {
        const { uploaded, failed } = await uploadStagedImages(
          order._id,
          order.revision,
          optionalImages,
        );
        if (failed.length) {
          imageWarning =
            `Order saved. ${uploaded} of ${optionalImages.length} images uploaded; ` +
            `${failed.length} failed: ` +
            failed.map((f) => `${f.name} (${f.message})`).join("; ") +
            ". You can attach them from Edit order.";
          // The Telegram notification waits for the announced images; tell it
          // the upload sequence is over so it is sent with the saved ones.
          if (!id)
            await api(`/order-media/${order._id}/uploads-complete`, {
              method: "POST",
            }).catch(() => {});
        }
      }
      if (mini) {
        setResult({ ...order, imageWarning });
        return;
      }
      navigate(
        `/commercial/orders/${order._id}${routeLocation.state?.detailTab && routeLocation.state.detailTab !== "overview" ? "?tab=" + routeLocation.state.detailTab : ""}`,
        {
          state: {
            ...routeLocation.state,
            shipmentSync: order.shipmentSync,
            imageWarning,
          },
        },
      );
    } catch (error) {
      // The form keeps everything that was entered. Only the message changes.
      setSaveError(error.message);
      setSaveErrorInfo(error.info?.action ? error.info : null);
      requestAnimationFrame(() => saveErrorRef.current?.focus());
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  function submit(event) {
    event.preventDefault();
    if (saving.current || busy) return;
    setAttempted(true);
    setSaveError("");
    setSaveErrorInfo(null);
    const [firstError] = Object.keys(stepErrors());
    if (firstError) {
      requestAnimationFrame(() => focusField(firstError));
      return;
    }
    if (mini && step < 3) {
      setStep(step + 1);
      setAttempted(false);
      setDraftNotice("");
      window.scrollTo(0, 0);
      return;
    }
    if (
      original?.shipment &&
      (agencyChange ||
        (original.deliveryAgency?.integrationType === "API" &&
          (original.shipment.tracking ||
            original.shipment.creationAttemptedAt ||
            original.shipment.providerAccepted ||
            original.shipment.providerParcelId) &&
          courierFields(original) !== courierFields(form, true)))
    ) {
      setProviderConfirmed(false);
      setEditDialog(true);
      return;
    }
    save();
  }

  function toggleSummary() {
    setSummaryOpen(!summaryOpen);
    if (!summaryOpen)
      requestAnimationFrame(() =>
        summaryRef.current?.scrollIntoView({ block: "end" }),
      );
  }

  const wilayaField = (
    <>
      <Field label="Wilaya *" error={errors.wilayaId}>
        <select
          name="wilayaId"
          required
          value={location.wilayaId}
          onChange={(event) => updateRoute("wilayaId", event.target.value)}
        >
          <option value="">Choose a Wilaya</option>
          {config.wilayas
            .filter(
              (wilaya) => wilaya.active || wilaya._id === location.wilayaId,
            )
            .map((wilaya) => (
              <option key={wilaya._id} value={wilaya._id}>
                {wilaya.name}
              </option>
            ))}
        </select>
      </Field>
    </>
  );
  const communeField = (
    <>
      <Field
        label="Commune *"
        error={errors.commune}
        hint={
          location.commune &&
          (!communeMatchesWilaya || (communes.length > 0 && !selectedCommune))
            ? `Previous commune: ${location.commune}`
            : undefined
        }
      >
        {communes.length ? (
          <select
            name="commune"
            required
            value={selectedCommune?.name || ""}
            onChange={(event) => setCommune(event.target.value)}
          >
            <option value="">Choose a commune</option>
            {communes.map(({ name }) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        ) : (
          <input
            name="commune"
            required
            maxLength={150}
            value={communeValue}
            readOnly={communeLoading}
            aria-busy={communeLoading}
            placeholder={communeLoading ? "Loading communes…" : undefined}
            enterKeyHint="next"
            onChange={(event) => setCommune(event.target.value)}
          />
        )}
      </Field>
      {communeLoading && (
        <small role="status" className="order-muted">
          Loading ABEX communes…
        </small>
      )}
      {communePath && !communeLoading && !communes.length && (
        <Retry onRetry={communeCatalog.reload}>
          {communeCatalog.error
            ? "ABEX commune lookup is unavailable."
            : "ABEX returned no communes for this route."}{" "}
          You can enter the commune manually.
        </Retry>
      )}
    </>
  );
  const addressField = (
    <>
      <Field label="Address *" error={errors.address}>
        <input
          name="address"
          required
          autoComplete="street-address"
          enterKeyHint="next"
          maxLength={500}
          value={location.address}
          onChange={(event) =>
            set("location", { ...location, address: event.target.value })
          }
        />
      </Field>
    </>
  );
  const extras = (
    <>
      <Disclosure
        label="Order note (optional)"
        initiallyOpen={Boolean(original?.note)}
      >
        <Field label="Order note">
          <textarea
            rows={3}
            maxLength={2000}
            value={form.note || ""}
            onChange={(event) => set("note", event.target.value)}
          />
        </Field>
      </Disclosure>
      <Disclosure
        label="Reference images (optional)"
        initiallyOpen={Boolean(mini || original?.images?.length)}
      >
        <Field
          label="Order images"
          hint={
            mini
              ? "JPEG, PNG or WebP · up to 6 images, 5 MB each"
              : `JPEG, PNG or WebP, 5 MB each, up to ${MAX_ORDER_IMAGES} per order. You can add more in several selections; images upload after the order is saved.`
          }
          error={imageError}
        >
          <input
            type="file"
            multiple
            accept={imageTypes.join(",")}
            disabled={remainingSlots === 0}
            onChange={chooseImages}
          />
        </Field>
        <p className="note" aria-live="polite" data-testid="image-count">
          {existingImages + optionalImages.length} of {MAX_ORDER_IMAGES} images
          {existingImages > 0 &&
            ` (${existingImages} saved, ${optionalImages.length} new)`}
          {" · "}
          {remainingSlots === 0
            ? "no slots remaining"
            : `${remainingSlots} ${remainingSlots === 1 ? "slot" : "slots"} remaining`}
        </p>
        <div className="tracking-image-strip">
          {original?.images?.map((image, index) =>
            mini ? (
              <SavedPreview key={image._id} image={image} id={id} />
            ) : (
              <img
                key={image._id}
                src={`/api/order-media/${id}/${image._id}`}
                alt={`Reference image ${index + 1}`}
              />
            ),
          )}
          {optionalImages.map(({ key, file }) => (
            <span className="staged-image" key={key}>
              <OptionalImagePreview file={file} />
              <button
                type="button"
                className="staged-image-remove"
                aria-label={`Remove ${file.name}`}
                title={`Remove ${file.name}`}
                onClick={() => removeStagedImage(key)}
              >
                <Trash2 size={14} aria-hidden="true" />
              </button>
            </span>
          ))}
        </div>
        {optionalImages.length > 0 && (
          <button
            type="button"
            className="text-link"
            onClick={() => {
              setOptionalImages([]);
              setImageError("");
            }}
          >
            Clear selected images
          </button>
        )}
      </Disclosure>
    </>
  );
  if (result)
    return (
      <section>
        <div className="mini-artwork">
          {optionalImages.map(({ file, key }) => (
            <OptionalImagePreview key={key} file={file} />
          ))}
        </div>
        <h1>Order {result.orderNumber} saved</h1>
        {result.tracking && <p>Tracking · {result.tracking}</p>}
        {result.shipmentSync?.success === false && (
          <p>Check courier synchronization in the CRM.</p>
        )}
        {result.imageWarning && <p>{result.imageWarning}</p>}
        <p>Return to Telegram to continue working.</p>
      </section>
    );
  return (
    <div className="order-entry">
      {mini && (
        <nav aria-label="Order steps">
          {["Customer", "Products", "Review"].map((name, i) => (
            <button
              type="button"
              key={name}
              disabled={busy || i + 1 >= step}
              aria-current={step === i + 1 ? "step" : undefined}
              onClick={() => {
                setStep(i + 1);
                setAttempted(false);
              }}
            >
              {i + 1} {name}
            </button>
          ))}
        </nav>
      )}
      {mini?.suggestion && step === 1 && (
        <details open>
          <summary>Check customer message</summary>
          <p dir="auto" style={{ whiteSpace: "pre-line" }}>
            {mini.suggestion}
          </p>
        </details>
      )}
      {!mini && (
        <Link
          className="back-link"
          to={
            id
              ? `/commercial/orders/${id}${routeLocation.state?.detailTab ? "?tab=" + routeLocation.state.detailTab : ""}`
              : "/commercial/orders"
          }
          state={routeLocation.state}
        >
          <ArrowLeft size={16} aria-hidden="true" />
          Back to {id ? "order" : "orders"}
        </Link>
      )}
      <h1>{id ? "Edit order" : "Create an order"}</h1>
      <form
        data-step={mini ? step : undefined}
        ref={formRef}
        className="order-entry-form"
        noValidate
        onSubmit={submit}
        onKeyDown={handleEntryKey}
        data-keyboard-open={keyboardOpen}
      >
        <fieldset disabled={busy} className="order-entry-fields">
          {invalidFields.length > 0 && (
            <div className="order-validation" role="alert">
              <strong>Check these fields before saving</strong>
              <ul>
                {invalidFields.map(([name, message]) => (
                  <li key={name}>
                    <button
                      className="text-link"
                      type="button"
                      onClick={() => focusField(name)}
                    >
                      {message}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <OrderSection title="Customer" hidden={mini && step !== 1}>
            {suggestions.data?.items?.map((c) => (
              <button
                type="button"
                key={c._id}
                onClick={() =>
                  set("customer", {
                    name: c.name,
                    phoneA: c.phoneA,
                    phoneB: c.phoneB || "",
                  })
                }
              >
                {c.name} · {c.phoneA}
              </button>
            ))}
            <Field label="Customer name *" error={errors.customerName}>
              <input
                name="customerName"
                required
                maxLength={150}
                autoComplete="name"
                enterKeyHint="next"
                value={customer.name}
                onChange={(event) =>
                  set("customer", { ...customer, name: event.target.value })
                }
              />
            </Field>
            <Field label="Primary phone *" error={errors.phoneA}>
              <input
                name="phoneA"
                required
                type="tel"
                inputMode="tel"
                autoComplete="tel"
                enterKeyHint="next"
                dir="ltr"
                maxLength={30}
                value={customer.phoneA}
                onChange={(event) =>
                  set("customer", { ...customer, phoneA: event.target.value })
                }
              />
            </Field>
            <Disclosure
              label="Second phone (optional)"
              initiallyOpen={Boolean(original?.customer?.phoneB)}
            >
              <Field label="Second phone number" error={errors.phoneB}>
                <input
                  name="phoneB"
                  type="tel"
                  inputMode="tel"
                  autoComplete="off"
                  enterKeyHint="next"
                  dir="ltr"
                  maxLength={30}
                  value={customer.phoneB || ""}
                  onChange={(event) =>
                    set("customer", { ...customer, phoneB: event.target.value })
                  }
                />
              </Field>
            </Disclosure>
            {mini && (
              <>
                {wilayaField}
                {communeField}
                {addressField}
              </>
            )}
          </OrderSection>

          <OrderSection title="Products" hidden={mini && step !== 2}>
            {mini && extras}
            <fieldset
              className="order-business"
              aria-describedby={
                errors.items ? "order-business-error" : undefined
              }
            >
              <legend>Business *</legend>
              <div className="order-business-options">
                {businesses
                  .filter(
                    (business) =>
                      hasBusinessAccess(user, business) &&
                      (original || context === "ALL" || context === business),
                  )
                  .map((business) => (
                    <label key={business}>
                      <input
                        name="items"
                        type="checkbox"
                        checked={items.some(
                          (item) => item.business === business,
                        )}
                        onChange={(event) =>
                          event.target.checked
                            ? addItem(business)
                            : removeItems((item) => item.business === business)
                        }
                      />
                      {human(business)}
                    </label>
                  ))}
              </div>
              {errors.items && (
                <small className="field-error" id="order-business-error">
                  {errors.items}
                </small>
              )}
              <ErrorBox error={itemError} />
            </fieldset>
            {businesses.map((business) => {
              const lines = items.filter((item) => item.business === business);
              if (!lines.length) return null;
              return (
                <div className="order-item-group" key={business}>
                  {lines.map((item, index) => (
                    <div className="order-item" key={item._key}>
                      <Field
                        label={business === "TAMQO" ? "Plan *" : "Product *"}
                        error={errors[`product-${item._key}`]}
                      >
                        <select
                          name={`product-${item._key}`}
                          required
                          value={item.catalogItemId}
                          onChange={(event) => {
                            const product = catalog(business).find(
                              (entry) => entry._id === event.target.value,
                            );
                            if (product)
                              editItem(item._key, {
                                catalogItemId: product._id,
                                unitPrice: product.price,
                              });
                          }}
                        >
                          {!catalog(business).some(
                            (entry) => entry._id === item.catalogItemId,
                          ) && (
                            <option value={item.catalogItemId}>
                              {item.name || "Choose an item"}
                            </option>
                          )}
                          {catalog(business)
                            .filter(
                              (entry) =>
                                entry.active ||
                                entry._id === item.catalogItemId,
                            )
                            .map((entry) => (
                              <option key={entry._id} value={entry._id}>
                                {entry.name}
                              </option>
                            ))}
                        </select>
                      </Field>
                      <div className="order-item-amounts">
                        <Field
                          label="Quantity *"
                          error={errors[`quantity-${item._key}`]}
                        >
                          <input
                            name={`quantity-${item._key}`}
                            required
                            type="number"
                            min="1"
                            max="10000"
                            inputMode="numeric"
                            enterKeyHint="next"
                            dir="ltr"
                            value={item.quantity}
                            onChange={(event) =>
                              editItem(item._key, {
                                quantity: event.target.value,
                              })
                            }
                          />
                        </Field>
                        <Field
                          label="Unit price (DA) *"
                          error={errors[`price-${item._key}`]}
                        >
                          <input
                            name={`price-${item._key}`}
                            required
                            type="number"
                            min="0"
                            step="0.01"
                            inputMode="decimal"
                            enterKeyHint="next"
                            dir="ltr"
                            value={item.unitPrice}
                            onChange={(event) =>
                              editItem(item._key, {
                                unitPrice: event.target.value,
                              })
                            }
                          />
                        </Field>
                      </div>
                      <div className="order-item-total">
                        <span>
                          Subtotal{" "}
                          <b dir="ltr">
                            {money(item.unitPrice * item.quantity)}
                          </b>
                        </span>
                        <button
                          type="button"
                          className="icon-button"
                          aria-label={`Remove ${human(business)} item ${index + 1}`}
                          onClick={() =>
                            removeItems((entry) => entry._key === item._key)
                          }
                        >
                          <Trash2 size={17} aria-hidden="true" />
                        </button>
                      </div>
                      {business === "LOGIX" ? (
                        <Disclosure
                          label="Specifications (optional)"
                          initiallyOpen={Boolean(item.specifications)}
                        >
                          <Field label="Specifications">
                            <input
                              maxLength={1000}
                              value={item.specifications || ""}
                              onChange={(event) =>
                                editItem(item._key, {
                                  specifications: event.target.value,
                                })
                              }
                            />
                          </Field>
                        </Disclosure>
                      ) : (
                        <label className="order-check">
                          <input
                            type="checkbox"
                            checked={Boolean(item.isRenewal)}
                            onChange={(event) =>
                              editItem(item._key, {
                                isRenewal: event.target.checked,
                              })
                            }
                          />
                          Subscription renewal
                        </label>
                      )}
                    </div>
                  ))}
                  <button
                    type="button"
                    className="order-add"
                    onClick={() => addItem(business)}
                  >
                    <Plus size={16} aria-hidden="true" /> Add {human(business)}{" "}
                    item
                  </button>
                </div>
              );
            })}
            <Field label="Order source *" error={errors.sourceId}>
              <select
                name="sourceId"
                required
                value={form.sourceId}
                onChange={(event) => set("sourceId", event.target.value)}
              >
                <option value="">Choose source</option>
                {config.sources
                  .filter(
                    (source) => source.active || source._id === form.sourceId,
                  )
                  .map((source) => (
                    <option key={source._id} value={source._id}>
                      {source.name}
                    </option>
                  ))}
              </select>
            </Field>
          </OrderSection>

          <OrderSection title="Delivery" hidden={mini && step !== 3}>
            {mini && (
              <>
                <div className="mini-artwork">
                  {original?.images.map((image) => (
                    <SavedPreview key={image._id} id={id} image={image} />
                  ))}
                  {optionalImages.map(({ file, key }) => (
                    <OptionalImagePreview key={key} file={file} />
                  ))}
                </div>
                <strong>
                  {customer.name} · {customer.phoneA}
                </strong>
                <p>
                  {location.address} · {location.commune} ·{" "}
                  {
                    config.wilayas.find((w) => w._id === location.wilayaId)
                      ?.name
                  }
                </p>
                {items.map((i) => (
                  <p key={i._key}>
                    {
                      catalog(i.business).find((p) => p._id === i.catalogItemId)
                        ?.name
                    }{" "}
                    × {i.quantity} · {money(i.quantity * i.unitPrice)}
                    <br />
                    {i.specifications}
                  </p>
                ))}
                <p>{form.note}</p>
              </>
            )}
            <Field
              label="Delivery agency *"
              error={errors.agencyId}
              hint={
                items.length &&
                !agencies.loading &&
                !agencies.error &&
                !eligible.length
                  ? "No agency serves all the selected businesses."
                  : undefined
              }
            >
              <select
                name="agencyId"
                required
                value={agency?._id || ""}
                onChange={(event) =>
                  updateRoute("agencyId", event.target.value)
                }
              >
                <option value="">
                  {agencies.loading
                    ? "Loading agencies…"
                    : items.length
                      ? "Choose agency"
                      : "Add an item first"}
                </option>
                {eligible.map((option) => (
                  <option key={option._id} value={option._id}>
                    {option.name}
                  </option>
                ))}
              </select>
            </Field>
            {agencies.error && (
              <Retry onRetry={agencies.reload}>
                Couldn’t load delivery agencies.
              </Retry>
            )}
            {!mini && wilayaField}
            <Field
              label="Delivery type"
              hint={
                delivery.type === "HOME"
                  ? "The courier delivers to the customer's address."
                  : "The customer collects the parcel from a courier office."
              }
            >
              <select
                name="deliveryType"
                value={delivery.type}
                onChange={(event) => updateRoute("type", event.target.value)}
              >
                <option value="HOME">Home</option>
                <option value="STOP_DESK">Stop desk</option>
              </select>
            </Field>
            {(!mini || communePath) && communeField}
            {hubPath && (hubs.length > 0 || errors.pickupHubId) && (
              <Field
                label="Pickup office *"
                error={errors.pickupHubId}
                hint={
                  selectedHub
                    ? [
                        selectedHub.street,
                        selectedHub.openingHours,
                        !selectedHub.inCommune &&
                          `This office is in ${selectedHub.district || "another commune"}.`,
                      ]
                        .filter(Boolean)
                        .join(" · ") || undefined
                    : undefined
                }
              >
                <select
                  name="pickupHubId"
                  required
                  disabled={!hubs.length}
                  value={selectedHub?.id || ""}
                  onChange={(event) =>
                    set("delivery", {
                      ...delivery,
                      pickupHubId: event.target.value || null,
                    })
                  }
                >
                  <option value="">
                    {hubsLoading
                      ? "Loading offices…"
                      : "Choose a pickup office"}
                  </option>
                  {hubs.map((hub) => (
                    <option key={hub.id} value={hub.id}>
                      {hub.name}
                      {hub.inCommune
                        ? ""
                        : ` (${hub.district || "other commune"})`}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            {hubsLoading && (
              <small role="status" className="order-muted">
                Loading ABEX pickup offices…
              </small>
            )}
            {hubPath && !hubsLoading && hubCatalog.error && (
              <Retry onRetry={hubCatalog.reload}>
                ABEX pickup offices could not be loaded. You can save the order;
                the office is confirmed when the parcel is created.
              </Retry>
            )}
            {!mini && addressField}
            <Field
              label="Delivery cost (DA) *"
              error={errors.deliveryCost}
              hint={
                agencyPrice !== undefined
                  ? `Agency rate: ${money(agencyPrice)}`
                  : rates.loading
                    ? "Loading agency rate…"
                    : rates.data
                      ? "No agency rate for this route."
                      : undefined
              }
            >
              <input
                name="deliveryCost"
                required
                type="number"
                min="0"
                step="0.01"
                inputMode="decimal"
                enterKeyHint="next"
                dir="ltr"
                value={deliveryCost}
                onChange={(event) => set("deliveryCharged", event.target.value)}
              />
            </Field>
            {rates.error && (
              <Retry onRetry={rates.reload}>
                Couldn’t load the agency rate. You can enter the cost manually.
              </Retry>
            )}
            {(form.deliveryCharged !== null || savedRate !== null) &&
              agencyPrice !== undefined &&
              (deliveryCost === "" || Number(deliveryCost) !== agencyPrice) && (
                <button
                  type="button"
                  className="text-link"
                  onClick={() => {
                    setKeepSavedRate(false);
                    set("deliveryCharged", null);
                  }}
                >
                  Use agency rate
                </button>
              )}
            <label className="order-check">
              <input
                type="checkbox"
                checked={Boolean(delivery.exchange)}
                onChange={(event) =>
                  set("delivery", {
                    ...delivery,
                    exchange: event.target.checked,
                  })
                }
              />
              Exchange shipment
            </label>
            {agency && !id && (
              <p className="order-muted">
                {agency.integrationType === "API" &&
                agency.capabilities?.createShipment
                  ? "Saving this order automatically creates a courier parcel. Tracking or synchronization details will appear on the order."
                  : "Save this order, then handle its shipment manually."}
              </p>
            )}
          </OrderSection>

          <OrderSection title="Payment" hidden={mini && step !== 3}>
            <Field label="Payment method">
              <select
                value={payment.method}
                onChange={(event) =>
                  set("payment", { ...payment, method: event.target.value })
                }
              >
                <option value="COD">Cash on delivery (COD)</option>
                <option value="ONLINE">Online · fully prepaid</option>
                <option value="MIXED">Mixed · partially prepaid</option>
              </select>
            </Field>
            {payment.method === "MIXED" && (
              <Field
                label="Amount paid online (DA) *"
                error={errors.amountPaid}
              >
                <input
                  name="amountPaid"
                  required
                  type="number"
                  min="0.01"
                  step="0.01"
                  inputMode="decimal"
                  enterKeyHint="done"
                  dir="ltr"
                  value={payment.amountPaidOnline}
                  onChange={(event) =>
                    set("payment", {
                      ...payment,
                      amountPaidOnline: event.target.value,
                    })
                  }
                />
              </Field>
            )}
            <dl className="order-payment-totals">
              <div>
                <dt>{totalLabel}</dt>
                <dd dir="ltr">{money(total)}</dd>
              </div>
              <div>
                <dt>Paid online</dt>
                <dd dir="ltr">{money(paid)}</dd>
              </div>
              <div>
                <dt>Courier to collect</dt>
                <dd dir="ltr">{money(balance)}</dd>
              </div>
            </dl>
            {!mini && extras}
          </OrderSection>
        </fieldset>
        <aside
          ref={summaryRef}
          className="order-entry-summary"
          data-expanded={mini ? step === 3 : summaryOpen}
          data-save-error={Boolean(saveError && !editDialog)}
          aria-label="Order summary"
        >
          <div id="order-entry-breakdown" className="order-breakdown">
            <h2>Order summary</h2>
            <dl>
              {businesses
                .filter((business) =>
                  items.some((item) => item.business === business),
                )
                .map((business) => (
                  <div key={business}>
                    <dt>{human(business)}</dt>
                    <dd dir="ltr">{money(subtotals[business])}</dd>
                  </div>
                ))}
              <div>
                <dt>Delivery</dt>
                <dd dir="ltr">
                  {deliveryCost === "" ? "Pending" : money(deliveryCost)}
                </dd>
              </div>
              <div className="order-breakdown-total">
                <dt>{totalLabel}</dt>
                <dd dir="ltr">{money(total)}</dd>
              </div>
              <div>
                <dt>Paid online</dt>
                <dd dir="ltr">{money(paid)}</dd>
              </div>
              <div>
                <dt>Courier to collect</dt>
                <dd dir="ltr">{money(balance)}</dd>
              </div>
            </dl>
          </div>
          {!editDialog && saveError && (
            <div ref={saveErrorRef} tabIndex={-1} className="order-save-error">
              {saveErrorInfo ? (
                <ShippingError info={saveErrorInfo} />
              ) : (
                <ErrorBox error={saveError} />
              )}
            </div>
          )}
          {draftNotice && <p role="status">{draftNotice}</p>}
          <div className="order-entry-actions">
            {mini && !id && (
              <button type="button" disabled={busy} onClick={keepDraft}>
                Save draft
              </button>
            )}
            <button
              className="order-summary-toggle"
              type="button"
              aria-controls="order-entry-breakdown"
              aria-expanded={summaryOpen}
              onClick={toggleSummary}
            >
              <span>
                <small>{totalLabel}</small>
                <b dir="ltr">{money(total)}</b>
              </span>
              <ChevronDown size={16} aria-hidden="true" />
            </button>
            <button className="primary" type="submit" disabled={busy}>
              {busy
                ? "Saving…"
                : mini && step < 3
                  ? "Continue"
                  : id
                    ? "Save changes"
                    : "Create order"}
            </button>
          </div>
        </aside>
      </form>
      {editDialog && (
        <Modal
          title={
            agencyChange
              ? "Change delivery agency?"
              : "Synchronize courier parcel?"
          }
          onClose={() => {
            if (!saving.current) setEditDialog(false);
          }}
        >
          <div className="modal-body" aria-busy={busy}>
            <p>
              {agencyChange
                ? "The old parcel must be deleted or cancelled at its agency before this order can move to the new agency. A new shipment will then be created or linked."
                : "These order changes may affect the courier parcel."}
            </p>
            {manualProviderStep ? (
              <label className="checkbox-field order-check">
                <input
                  type="checkbox"
                  checked={providerConfirmed}
                  disabled={busy}
                  onChange={(event) =>
                    setProviderConfirmed(event.target.checked)
                  }
                />
                {agencyChange
                  ? original.shipment.provider === "ABEX"
                    ? "I resolved the old parcel in the ABEX portal."
                    : "I marked the old parcel Supprimée at the delivery agency."
                  : "I updated the courier parcel to match this order."}
              </label>
            ) : (
              <p>
                The delivery agency supports automatic synchronization. A
                provider error will be shown on the order.
              </p>
            )}
            {saveError && (
              <div ref={saveErrorRef} tabIndex={-1}>
                <ErrorBox error={saveError} />
              </div>
            )}
            <div className="modal-actions">
              <button
                type="button"
                disabled={busy}
                onClick={() => setEditDialog(false)}
              >
                Keep editing
              </button>
              <button
                type="button"
                className="primary"
                disabled={busy || (manualProviderStep && !providerConfirmed)}
                onClick={() =>
                  save({
                    providerUpdateConfirmed: !agencyChange && providerConfirmed,
                    providerDeletionConfirmed:
                      agencyChange && providerConfirmed,
                  })
                }
              >
                {busy ? "Saving…" : "Save changes"}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
