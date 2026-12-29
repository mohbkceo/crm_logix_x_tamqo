import { useEffect, useState } from "react";
import { Routes, Route, useParams } from "react-router-dom";
import {
  api,
  ConfigContext,
  useApi,
  setTelegramInit,
  setActiveOrganization,
} from "../api";
import { UserContext } from "../access";
import { BusinessContext } from "../app/providers/BusinessContext";
import { Loading, ErrorBox } from "../components";
import { OrderForm } from "./OrderForm";
import { ImportData } from "./ImportData";
import "./telegram-mini.css";

const params = new URLSearchParams(location.hash.slice(1));
const init = window.Telegram?.WebApp?.initData || params.get("tgWebAppData");
if (init) {
  setTelegramInit(init);
  setActiveOrganization(location.pathname.split("/")[2]);
  window.Telegram?.WebApp?.ready();
  window.Telegram?.WebApp?.expand();
}

function Editor() {
  const { draftId, id } = useParams();
  const config = useApi("/config");
  const [draft, setDraft] = useState(null),
    [error, setError] = useState("");
  useEffect(() => {
    if (!draftId) return;
    const controller = new AbortController();
    const signal = controller.signal;
    const path = "/telegram-mini/draft/" + draftId;
    async function load() {
      const data = await api(path, { signal });
      if (data.orderId)
        throw new Error(
          "This order has already been saved. Return to the bot to open it.",
        );
      const images = await Promise.all(
        Array.from({ length: data.count }, async (_, index) => {
          const blob = await api(path + "/" + index, { signal, asBlob: true });
          return {
            key: "draft-" + index,
            file: new File([blob], "Reference " + (index + 1), {
              type: blob.type,
            }),
          };
        }),
      );
      if (!signal.aborted) setDraft({ ...data, images });
    }
    load().catch((e) => {
      if (!signal.aborted) setError(e.message);
    });
    return () => controller.abort();
  }, [draftId]);
  if (error || config.error) return <ErrorBox error={error || config.error} />;
  if (!config.data || (!id && !draft)) return <Loading />;
  return (
    <ConfigContext.Provider value={config}>
      <OrderForm mini={draft || { edit: true }} />
    </ConfigContext.Provider>
  );
}
function Report() {
  const { data, error } = useApi("/telegram-mini/report" + location.search);
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  return (
    <section>
      <h1>My activity</h1>
      <p>{data.title}</p>
      <dl>
        {data.rows.map(([label, value]) => (
          <div className="mini-row" key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
function Workspace() {
  const { data, error } = useApi("/telegram-mini/me");
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  return (
    <UserContext.Provider value={data}>
      <BusinessContext.Provider value={{ business: "ALL" }}>
        <Routes>
          <Route path="/telegram/:org/new/:draftId" element={<Editor />} />
          <Route path="/telegram/:org/edit/:id" element={<Editor />} />
          <Route
            path="/telegram/:org/import"
            element={<ImportData heading="Import orders" />}
          />
          <Route path="/telegram/:org/report" element={<Report />} />
        </Routes>
      </BusinessContext.Provider>
    </UserContext.Provider>
  );
}
export default function TelegramMini() {
  return (
    <main className="telegram-mini">
      {init ? (
        <Workspace />
      ) : (
        <ErrorBox error="Open this form from your linked Telegram chat." />
      )}
    </main>
  );
}
