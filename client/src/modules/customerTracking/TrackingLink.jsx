import { useEffect, useState } from "react";
import { Copy, ExternalLink, MessageCircle } from "lucide-react";
import { api, date, number } from "../../api";
import { Banner, ConfirmDialog, ErrorBox, Loading, Modal, useToast } from "../../components";
import "../advertisements/advertisements.css";

// The customer's private tracking link of one order: open, copy, share,
// preview, choose visible photos, turn off or replace. Opening this dialog
// creates the link when the order has none.
export function TrackingLinkDialog({ orderId, onClose }) {
  const toast = useToast();
  const [link, setLink] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState("");
  const [preview, setPreview] = useState(false);
  const path = `/customer-tracking/orders/${orderId}`;

  async function run(request, message) {
    setBusy(true);
    setError("");
    try {
      setLink(await request());
      if (message) toast(message);
    } catch (e) {
      if (!e.stale) setError(e.message);
    } finally {
      setBusy(false);
      setConfirm("");
    }
  }
  useEffect(() => {
    let current = true;
    api(`/customer-tracking/orders/${orderId}/link`, { method: "POST" })
      .then((data) => current && setLink(data))
      .catch((e) => current && !e.stale && setError(e.message));
    return () => {
      current = false;
    };
  }, [orderId]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(link.url);
      toast("Link copied.");
    } catch {
      setError("The browser blocked copying. Select the link and copy it.");
    }
  }
  const choose = (id) => {
    const imageIds = link.images.filter((i) => (i._id === id ? !i.approved : i.approved)).map((i) => i._id);
    run(() => api(`${path}/images`, { method: "PUT", body: { imageIds } }));
  };

  if (confirm)
    return (
      <ConfirmDialog
        title={confirm === "revoke" ? "Turn off this link?" : "Replace this link?"}
        confirmLabel={confirm === "revoke" ? "Turn off" : "Replace link"}
        destructive={confirm === "revoke"}
        busy={busy}
        onClose={() => setConfirm("")}
        onConfirm={() => run(() => api(`${path}/${confirm}`, { method: "POST" }), confirm === "revoke" ? "Link turned off." : "New link created.")}
      >
        {confirm === "revoke"
          ? "The customer can no longer open their tracking page. You can create a new link later."
          : "The current link stops working and the customer needs the new one."}
      </ConfirmDialog>
    );
  return (
    <Modal title={link ? `Customer tracking · ${link.orderNumber}` : "Customer tracking"} wide={preview} onClose={onClose}>
      <div className="modal-body">
        <ErrorBox error={error} />
        {!link && !error && <Loading />}
        {link && !link.brand.enabled && <Banner tone="warning">The tracking page of {link.brand.name} is turned off in Settings, so this link shows nothing yet.</Banner>}
        {link?.active && (
          <>
            <div className="tl-url">
              <input readOnly value={link.url} aria-label="Customer tracking link" onFocus={(e) => e.target.select()} />
              <button type="button" className="primary" onClick={copy}><Copy size={15} aria-hidden="true" /> Copy</button>
            </div>
            <div className="tl-actions">
              {link.whatsappUrl && <a className="button" href={link.whatsappUrl} target="_blank" rel="noopener noreferrer"><MessageCircle size={15} aria-hidden="true" /> Send on WhatsApp</a>}
              <a className="button" href={link.previewUrl} target="_blank" rel="noopener noreferrer"><ExternalLink size={15} aria-hidden="true" /> Open page</a>
              <button type="button" aria-pressed={preview} onClick={() => setPreview(!preview)}>{preview ? "Hide preview" : "Preview"}</button>
            </div>
            {preview && <iframe className="phone-frame" title="Customer tracking page" src={link.previewUrl} />}
            {link.images.length > 0 && (
              <fieldset className="ad-choices" style={{ marginTop: 16 }} disabled={busy || !link.canManage}>
                <legend>Photos the customer can see</legend>
                <p className="muted">None by default. Check that a photo has no internal notes before showing it.</p>
                <div className="tl-images">
                  {link.images.map((image, i) => (
                    <label key={image._id}>
                      <input type="checkbox" checked={image.approved} onChange={() => choose(image._id)} aria-label={`Show photo ${i + 1} to the customer`} />
                      <img src={`${image.url}?thumbnail=true`} alt="" loading="lazy" />
                    </label>
                  ))}
                </div>
              </fieldset>
            )}
          </>
        )}
        {link && !link.active && <Banner tone="info" title="This link is turned off">The customer cannot open their tracking page{link.revokedAt ? ` since ${date(link.revokedAt, true)}` : ""}.</Banner>}
        {link && (
          <div className="tl-foot">
            <small className="muted">{link.views ? `Opened ${number(link.views)} ${link.views === 1 ? "time" : "times"}, last on ${date(link.lastViewedAt, true)}` : "Not opened by the customer yet"}</small>
            {link.canManage && (
              <span className="button-group">
                {link.active && <button type="button" className="danger-text" disabled={busy} onClick={() => setConfirm("revoke")}>Turn off</button>}
                <button type="button" disabled={busy} onClick={() => (link.active ? setConfirm("regenerate") : run(() => api(`${path}/regenerate`, { method: "POST" }), "New link created."))}>{link.active ? "Replace link" : "Create a new link"}</button>
              </span>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}
