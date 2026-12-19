import { useEffect, useState } from "react";
import { quote, type Intent, type Handoff, type Item } from "@ext/inbox.ts";
import { destination } from "@ext/records.ts";
import { Clock3, Send } from "lucide-react";
import { ReviewBar, ReviewSheet } from "@/components/review-sheet";
import { Button } from "@/components/ui/button";
import { useConnection, useControls, useStored } from "@/lib/extension";
import { useI18n } from "@/lib/i18n";

type Submit = (intent: Intent) => Promise<void>;
type View = { handoff?: Handoff; inboxItems?: Item[]; inboxIssue?: string };

function Review({ draft, submit }: { draft: Handoff; submit: Submit }) {
  const { t, language } = useI18n();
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
  const [timedOut, setTimedOut] = useState(() => draft.expires <= Date.now());
  useEffect(() => {
    const timer = setTimeout(() => setTimedOut(true), Math.max(0, draft.expires - Date.now()));
    return () => clearTimeout(timer);
  }, [draft.expires]);
  const ready = connection?.state === "connected" && connection.channel?.encrypted;
  const expired = session !== "" && live?.[session]?.generation !== draft.choices[session];
  return (
    <div className="space-y-3">
      {!ready && (
        <p className="text-xs text-muted-foreground" role="status">
          {t("inboxOffline")}
        </p>
      )}
      <div>
        <div className="divide-y">
          {draft.entries.map(({ tabId, content }, index) => {
            const item = quote(content, full);
            const owner = controls?.[tabId];
            return (
              <label
                className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-3 gap-y-1 py-3"
                key={tabId}
              >
                <input
                  data-inbox-entry={index}
                  className="row-span-4 mt-0.5"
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
                <span className="block break-words whitespace-pre-wrap text-sm font-medium">
                  <bdi>{item.text ?? item.title}</bdi>
                </span>
                <span className="text-xs text-muted-foreground">
                  {owner ? t("tabControlled", { session: owner.session }) : t("tabNotControlled")}
                </span>
                <span className="block break-all font-mono text-xs text-muted-foreground" dir="ltr">
                  {item.source}
                </span>
                {item.url && (
                  <span
                    className="block break-all font-mono text-xs text-muted-foreground"
                    dir="ltr"
                  >
                    {item.url}
                  </span>
                )}
              </label>
            );
          })}
        </div>
        <label className="flex items-start gap-3 pt-1 text-xs text-muted-foreground">
          <input
            id="inbox-include-url"
            className="mt-0.5"
            type="checkbox"
            checked={full}
            onChange={(event) => setFull(event.target.checked)}
          />
          {t("includeUrlDetails")}
        </label>
      </div>
      <label className="flex flex-wrap items-center justify-between gap-3 border-t pt-4 font-medium">
        {t("sendTask")}
        <select
          className="h-9 w-56 max-w-full rounded-lg border border-input bg-card px-3 text-sm font-normal focus-visible:outline-ring"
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
      {(expired || timedOut) && <p role="alert">{t("retryHandoff")}</p>}
      <p className="text-xs text-muted-foreground">{t("inboxWarning")}</p>
      {!timedOut && (
        <p className="flex items-start gap-2 text-xs text-muted-foreground">
          <Clock3 aria-hidden className="size-4 shrink-0" />
          <span>
            {t("sendExpiry", { time: new Date(draft.expires).toLocaleTimeString(language) })}
          </span>
        </p>
      )}
      <ReviewBar>
        <Button
          variant="outline"
          id="inbox-cancel"
          onClick={() => void submit({ inbox: "dismiss", review: draft.id })}
        >
          {t("discardHandoff")}
        </Button>
        <Button
          id="inbox-send"
          disabled={!ready || !session || expired || timedOut || !indices.length}
          onClick={(event) => {
            if (event.isTrusted && draft.expires > Date.now())
              void submit({ inbox: "send", review: draft.id, session, indices, full });
          }}
        >
          {t("deliverCount", { count: indices.length })}
        </Button>
      </ReviewBar>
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
          <div className="max-h-64 divide-y overflow-y-auto">
            {options.map((tab) => (
              <label key={tab.id} className="block py-2">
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
                <span className="ms-2 text-sm font-medium">
                  <bdi>{tab.title}</bdi>
                </span>
                <span className="block break-all text-xs text-muted-foreground" dir="ltr">
                  {tab.url}
                </span>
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
    <ReviewSheet id="inbox-review" icon={Send} title={t("sendToOMW")}>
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
      {!!data?.inboxItems?.length && (
        <div className="divide-y border-t">
          {data.inboxItems.map((item) => (
            <div key={item.id} className="flex items-center justify-between gap-3 py-3">
              <div className="min-w-0 space-y-1">
                <p
                  className={
                    item.status === "pending"
                      ? "text-xs font-medium"
                      : "text-xs text-muted-foreground"
                  }
                >
                  {t(
                    item.status === "acknowledged"
                      ? "inboxAck"
                      : item.status === "read"
                        ? "inboxRead"
                        : "inboxPending",
                  )}
                </p>
                <p className="break-words text-sm font-medium">
                  <bdi>{item.session}</bdi>
                </p>
                <p className="break-all text-xs text-muted-foreground" dir="ltr">
                  {item.origin}
                </p>
              </div>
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
        </div>
      )}
    </ReviewSheet>
  );
}
