import { useState } from "react";
import { quote, type Intent, type Handoff, type Item } from "@ext/inbox.ts";
import { destination } from "@ext/records.ts";
import { Button } from "@/components/ui/button";
import { useConnection, useControls, useStored } from "@/lib/extension";
import { useI18n } from "@/lib/i18n";

type Submit = (intent: Intent) => Promise<void>;
type View = { handoff?: Handoff; inboxItems?: Item[]; inboxIssue?: string };

function Review({ draft, submit }: { draft: Handoff; submit: Submit }) {
  const { t } = useI18n();
  const connection = useConnection();
  const controls = useControls();
  const live = useStored(
    async () => {
      const { sessions } = await chrome.storage.session.get<{
        sessions?: Record<string, { generation?: string }>;
      }>("sessions");
      return sessions ?? {};
    },
    ["sessions"],
    "session",
  );
  const [full, setFull] = useState(false);
  const [session, setSession] = useState("");
  const [indices, setIndices] = useState(() => draft.entries.map((_, i) => i));
  const ready = connection?.state === "connected" && connection.channel?.encrypted;
  const expired = session !== "" && live?.[session]?.generation !== draft.choices[session];
  return (
    <div className="space-y-3" id="inbox-review">
      {draft.entries.map(({ tabId, content }, index) => {
        const item = quote(content, full);
        const owner = controls?.[tabId];
        return (
          <label className="block space-y-1 border-t pt-3" key={tabId}>
            <input
              type="checkbox"
              checked={indices.includes(index)}
              onChange={(event) =>
                setIndices(
                  event.target.checked
                    ? [...indices, index].sort((a, b) => a - b)
                    : indices.filter((i) => i !== index),
                )
              }
            />
            <span className="ms-2">
              {owner ? t("tabControlled", { session: owner.session }) : t("tabNotControlled")}
            </span>
            <p className="break-words whitespace-pre-wrap">
              <bdi>{item.text ?? item.title}</bdi>
            </p>
            <p className="break-all font-mono text-xs" dir="ltr">
              {item.source}
            </p>
            {item.url && (
              <p className="break-all font-mono text-xs" dir="ltr">
                {item.url}
              </p>
            )}
          </label>
        );
      })}
      <label className="block">
        <input type="checkbox" checked={full} onChange={(event) => setFull(event.target.checked)} />{" "}
        {t("includeUrlDetails")}
      </label>
      <p>{ready ? t("inboxOnline") : t("inboxOffline")}</p>
      <label className="block">
        {t("sendTask")}
        <select
          className="ms-2 rounded border bg-card p-1"
          id="inbox-destination"
          value={session}
          onChange={(event) => setSession(event.target.value)}
        >
          <option value="">{t("chooseTask")}</option>
          {Object.keys(draft.choices).map((name) => (
            <option
              key={name}
              value={name}
              disabled={live?.[name]?.generation !== draft.choices[name]}
            >
              {name}
            </option>
          ))}
        </select>
      </label>
      {expired && <p role="alert">{t("retryHandoff")}</p>}
      <p>{t("sendExpiry", { time: new Date(draft.expires).toLocaleTimeString() })}</p>
      <p className="text-xs text-muted-foreground">{t("inboxWarning")}</p>
      <div className="flex gap-2">
        <Button
          id="inbox-send"
          disabled={!ready || !session || expired || !indices.length}
          onClick={(event) => {
            if (event.isTrusted)
              void submit({ inbox: "send", review: draft.id, session, indices, full });
          }}
        >
          {t("deliverCount", { count: indices.length })}
        </Button>
        <Button
          variant="outline"
          id="inbox-cancel"
          onClick={() => void submit({ inbox: "dismiss", review: draft.id })}
        >
          {t("discardHandoff")}
        </Button>
      </div>
    </div>
  );
}

function Picker({ submit }: { submit: Submit }) {
  const { t } = useI18n();
  const [options, setOptions] = useState<chrome.tabs.Tab[]>([]);
  const [tabs, setTabs] = useState<number[]>([]);
  async function list() {
    const entries = await chrome.tabs.query({ windowType: "normal" });
    setOptions(
      entries.filter(
        (tab) => !!tab.id && !tab.incognito && !tab.pendingUrl && destination(tab.url),
      ),
    );
    setTabs([]);
  }
  return (
    <div className="space-y-2">
      <Button id="inbox-tabs" variant="outline" onClick={() => void list()}>
        {t("choosePages")}
      </Button>
      {options.length > 0 && (
        <>
          <div className="max-h-64 space-y-2 overflow-y-auto">
            {options.map((tab) => (
              <label key={tab.id} className="block break-all">
                <input
                  type="checkbox"
                  data-inbox-tab={tab.id}
                  checked={tabs.includes(tab.id!)}
                  disabled={!tabs.includes(tab.id!) && tabs.length >= 10}
                  onChange={(event) =>
                    setTabs(
                      event.target.checked
                        ? [...tabs, tab.id!]
                        : tabs.filter((id) => id !== tab.id),
                    )
                  }
                />{" "}
                <bdi>{tab.title}</bdi> <bdi>{tab.url}</bdi>
              </label>
            ))}
          </div>
          <Button
            id="inbox-preview"
            disabled={!tabs.length}
            onClick={() => void submit({ inbox: "choose", tabs })}
          >
            {t("reviewPages")}
          </Button>
        </>
      )}
    </div>
  );
}

export function Inbox() {
  const { t } = useI18n();
  const keys: (keyof View)[] = ["handoff", "inboxItems", "inboxIssue"];
  const data = useStored(() => chrome.storage.session.get<View>(keys), keys, "session");
  const [error, setError] = useState("");
  const submit: Submit = async (intent) => {
    const answer = await chrome.runtime.sendMessage<Intent, { error?: string }>(intent);
    setError(answer.error ?? "");
  };
  const issue = error || data?.inboxIssue;
  return (
    <section className="space-y-3 rounded-xl border bg-card p-4 text-sm">
      <h2 className="font-medium">{t("sendToOMW")}</h2>
      {issue && (
        <p role="alert">
          {t(
            issue === "no_session"
              ? "startTask"
              : issue === "inbox_full"
                ? "fullInbox"
                : issue === "result_too_large"
                  ? "smallerSelection"
                  : "retryHandoff",
          )}
        </p>
      )}
      {data?.handoff ? (
        <Review key={data.handoff.id} draft={data.handoff} submit={submit} />
      ) : (
        <Picker submit={submit} />
      )}
      {data?.inboxItems?.map((item) => (
        <div
          key={item.id}
          className="flex flex-wrap items-center justify-between gap-2 border-t pt-2"
        >
          <span className="break-all">
            <bdi>{item.session}</bdi> · {item.origin} (
            {t(
              item.status === "acknowledged"
                ? "inboxAck"
                : item.status === "read"
                  ? "inboxRead"
                  : "inboxPending",
            )}
            )
          </span>
          <Button
            variant="outline"
            size="sm"
            data-revoke={item.id}
            onClick={() => void submit({ inbox: "revoke", id: item.id })}
          >
            {t("revokeItem")}
          </Button>
        </div>
      ))}
    </section>
  );
}
