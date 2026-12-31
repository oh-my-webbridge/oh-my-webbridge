import { useEffect, useState, useRef } from "react";
import { quote, type Intent, type Handoff, type Item } from "@ext/inbox.ts";
import { destination } from "@ext/records.ts";
import {
  ArrowRight,
  Inbox as InboxIcon,
  Link2,
  Mail,
  MailOpen,
  CheckCheck,
  Send,
  Undo2,
} from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
import { ReviewBar, ReviewSheet, reviewSpring } from "@/components/review-sheet";
import { ReviewChoice } from "@/components/review-choice";
import { SiteIcon } from "@/components/site-icon";
import { Switch } from "@/components/ui/switch";
import { Button } from "@/components/ui/button";
import { useConnection, useControls, useStored } from "@/lib/extension";
import { useI18n } from "@/lib/i18n";

type Submit = (intent: Intent) => Promise<void>;
type View = { handoff?: Handoff; inboxItems?: Item[]; inboxIssue?: string };

function Address({ value, base }: { value: string; base: string }) {
  const extra = value.slice(base.length);
  return (
    <span className="block break-all font-mono text-xs text-muted-foreground" dir="ltr">
      {base}
      {extra && (
        <motion.span
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.18 }}
          className="rounded-sm bg-(--omw-primary-tint) font-medium text-foreground"
        >
          {extra}
        </motion.span>
      )}
    </span>
  );
}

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
  const [sending, setSending] = useState(false);
  const reduce = useReducedMotion();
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
            const base = quote(content, false);
            const item = full ? quote(content, true) : base;
            const owner = controls?.[tabId];
            return (
              <label
                className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-3 gap-y-1 py-2"
                key={tabId}
              >
                <ReviewChoice
                  data-inbox-entry={index}
                  className="row-span-4"
                  checked={indices.includes(index)}
                  onChange={(event) =>
                    setIndices(
                      event.target.checked
                        ? [...indices, index].sort((a, b) => a - b)
                        : indices.filter((i) => i !== index),
                    )
                  }
                />
                <span className="flex items-center gap-2 text-sm font-medium">
                  <SiteIcon url={item.url ?? base.source} />
                  <bdi>{item.text ?? item.title}</bdi>
                </span>
                <span className="text-xs text-muted-foreground">
                  {owner ? t("tabControlled", { session: owner.session }) : t("tabNotControlled")}
                </span>
                <Address value={item.source} base={base.source} />
                {item.url && base.url && <Address value={item.url} base={base.url} />}
              </label>
            );
          })}
        </div>
        <div className="flex items-center justify-between gap-4 pt-2">
          <label
            id="url-detail-label"
            htmlFor="inbox-include-url"
            className="flex cursor-pointer items-center gap-3"
          >
            <Link2 aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            {t("includeUrlDetails")}
          </label>
          <Switch
            id="inbox-include-url"
            aria-labelledby="url-detail-label"
            className="data-unchecked:bg-muted-foreground data-unchecked:transition-none data-unchecked:[&_[data-slot=switch-thumb]]:transition-none motion-reduce:[&_[data-slot=switch-thumb]]:transition-none"
            checked={full}
            onCheckedChange={setFull}
          />
        </div>
      </div>
      <label className="flex flex-wrap items-center justify-between gap-3 border-t pt-4 font-medium">
        <span className="flex items-center gap-3">
          <motion.span
            aria-hidden
            initial={false}
            animate={{ x: session && !reduce ? 4 : 0, opacity: session ? 1 : 0.65 }}
            transition={reviewSpring}
          >
            <ArrowRight className="size-4" />
          </motion.span>
          {t("sendTask")}
        </span>
        <select
          className="h-9 w-full max-w-full rounded-[3px] border border-input bg-background px-3 text-sm font-normal focus-visible:outline-ring @sm:w-56"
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
      <ReviewBar
        notice={
          timedOut
            ? undefined
            : t("sendExpiry", { time: new Date(draft.expires).toLocaleTimeString(language) })
        }
      >
        <Button
          variant="outline"
          id="inbox-cancel"
          disabled={sending}
          onClick={() => void submit({ inbox: "dismiss", review: draft.id })}
        >
          {t("discardHandoff")}
        </Button>
        <Button
          id="inbox-send"
          loading={sending}
          disabled={!ready || !session || expired || timedOut || !indices.length}
          onClick={(event) => {
            if (event.isTrusted && !sending && draft.expires > Date.now()) {
              setSending(true);
              void submit({ inbox: "send", review: draft.id, session, indices, full }).finally(() =>
                setSending(false),
              );
            }
          }}
        >
          <motion.span
            aria-hidden
            initial={false}
            animate={{ x: session && !reduce ? 0 : -3, opacity: session ? 1 : 0.65 }}
            transition={reviewSpring}
          >
            <Send className="size-4" />
          </motion.span>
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
        <InboxIcon className="size-4" aria-hidden />
        {t("choosePages")}
      </Button>
      {options.length > 0 && (
        <>
          <div className="max-h-64 divide-y overflow-y-auto">
            {options.map((tab) => (
              <label key={tab.id} className="flex items-start gap-2.5 py-2">
                <input
                  className="mt-1"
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
                />
                <SiteIcon className="mt-0.5" favIconUrl={tab.favIconUrl} url={tab.url} />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium">
                    <bdi>{tab.title}</bdi>
                  </span>
                  <span className="block break-all text-xs text-muted-foreground" dir="ltr">
                    {tab.url}
                  </span>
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
  const { t, language } = useI18n();
  const reduce = useReducedMotion();
  const keys: (keyof View)[] = ["handoff", "inboxItems", "inboxIssue"];
  const data = useStored(() => chrome.storage.session.get<View>(keys), keys, "session");
  const [error, setError] = useState("");
  const panel = useRef<HTMLDivElement>(null);
  const [sentFrom, setSentFrom] = useState<{ review: string; height: number }>();
  const submit: Submit = async (intent) => {
    if (intent.inbox === "send" && panel.current)
      setSentFrom({ review: intent.review, height: panel.current.offsetHeight });
    const answer = await chrome.runtime.sendMessage<Intent, { error?: string }>(intent);
    setError(answer.error ?? "");
  };
  const issue = error || data?.inboxIssue;
  // Only a matching receipt collapses the form. Newly opened lists are usable immediately.
  const delivered =
    sentFrom && !data?.handoff && data?.inboxItems?.some((item) => item.review === sentFrom.review);
  return (
    <ReviewSheet id="inbox-review" title={t("sendToOMW")}>
      <motion.div
        key={data?.handoff?.id ?? "mailbox"}
        ref={panel}
        className="space-y-4"
        initial={delivered && !reduce ? { height: sentFrom.height } : false}
        animate={{ height: "auto" }}
        transition={reviewSpring}
      >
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
          <div className="divide-y border-t" aria-live="polite" aria-relevant="additions text">
            {data.inboxItems.toReversed().map((item) => {
              const display = item.content && quote(item.content, false);
              const expires = new Date(item.expires);
              return (
                <motion.div
                  key={item.id}
                  initial={
                    delivered && sentFrom.review === item.review
                      ? { opacity: 0.6, y: reduce ? 0 : 4 }
                      : false
                  }
                  animate={{ opacity: 1, y: 0 }}
                  transition={reviewSpring}
                  className="flex flex-wrap items-center justify-between gap-3 py-3"
                >
                  <div className="min-w-0 space-y-1">
                    <p
                      className={
                        item.status === "pending"
                          ? "text-xs font-medium"
                          : "text-xs text-muted-foreground"
                      }
                    >
                      <motion.span
                        aria-hidden
                        key={item.status}
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        className="me-2 inline-block align-middle"
                      >
                        {item.status === "acknowledged" ? (
                          <CheckCheck className="size-4" />
                        ) : item.status === "read" ? (
                          <MailOpen className="size-4" />
                        ) : (
                          <Mail className="size-4" />
                        )}
                      </motion.span>
                      {t(
                        item.status === "acknowledged"
                          ? "inboxAck"
                          : item.status === "read"
                            ? "inboxRead"
                            : "inboxPending",
                      )}
                    </p>
                    <p className="break-words text-sm font-medium">
                      {display?.title && display.title !== display.source && (
                        <>
                          <bdi>{display.title}</bdi>{" "}
                          <ArrowRight
                            className="inline-block size-4 text-muted-foreground"
                            aria-hidden
                          />{" "}
                        </>
                      )}
                      <bdi>{item.session}</bdi>
                    </p>
                    <p className="break-all text-xs text-muted-foreground" dir="ltr">
                      {display?.source ?? item.origin}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {t("backupExpires")}{" "}
                      <time dateTime={expires.toISOString()}>
                        {expires.toLocaleTimeString(language)}
                      </time>
                    </p>
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    data-revoke={item.id}
                    onClick={() => void submit({ inbox: "revoke", id: item.id })}
                  >
                    <Undo2 className="size-4" aria-hidden />
                    {t("revokeItem")}
                  </Button>
                </motion.div>
              );
            })}
          </div>
        )}
      </motion.div>
    </ReviewSheet>
  );
}
