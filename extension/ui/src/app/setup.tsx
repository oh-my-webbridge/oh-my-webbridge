import { startPairV1, type PairDiscovery, type PairV1Client } from "@ext/channel.ts";
import type { MessageKey } from "@ext/i18n.ts";
import { claimPairV1, pair, peerMessage, proposePairV1 } from "@ext/status.ts";
import { CheckIcon, CopyIcon, KeyRoundIcon, RefreshCwIcon, TerminalIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type * as React from "react";
import { CommandRow } from "@/components/command-row";
import { PromptExamples } from "@/components/prompt-examples";
import { PageTitle } from "@/components/rail-page";
import { Step, Steps, type StepState } from "@/components/steps";
import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { OTPField, OTPFieldInput, OTPFieldSeparator } from "@/components/ui/otp-field";
import {
  Progress,
  ProgressIndicator,
  ProgressLabel,
  ProgressTrack,
} from "@/components/ui/progress";
import { Spinner } from "@/components/ui/spinner";
import {
  isFirefox,
  useConnection,
  useDaemon,
  useSkills,
  useToken,
  useUserScripts,
  version,
} from "@/lib/extension";
import { useI18n } from "@/lib/i18n";

function AgentPromptBox({
  statusNote,
  prompt,
}: {
  statusNote: string;
  prompt: string;
}): React.ReactElement {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);

  const copyPrompt = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(prompt);
      setCopyFailed(false);
      setCopied(true);
    } catch {
      setCopyFailed(true);
    }
  };

  return (
    <div className="border border-border bg-(--omw-rail)">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-1.5">
        <span className="flex items-center gap-1.5 font-mono text-[11px] font-medium text-muted-foreground">
          <TerminalIcon aria-hidden className="size-3.5" />
          {t("setupAgentPromptTitle")}
        </span>
        <Button
          className="max-w-full whitespace-normal max-sm:h-auto max-sm:min-h-7 max-sm:px-1 max-sm:text-xs"
          onClick={() => void copyPrompt()}
          size="xs"
          variant="outline"
        >
          {copied ? (
            <CheckIcon aria-hidden className="size-[14px]" />
          ) : (
            <CopyIcon aria-hidden className="size-[14px]" />
          )}
          {copied ? t("copied") : t("copyPrompt")}
        </Button>
      </div>
      <div className="space-y-2 p-3">
        <p className="text-xs leading-5 text-muted-foreground">{statusNote}</p>
        <p className="select-all wrap-anywhere bg-background px-3 py-2 font-mono text-xs leading-5 text-foreground">
          {prompt}
        </p>
        {copyFailed && (
          <p className="text-xs text-destructive" role="alert">
            {t("promptCopyFailed")}
          </p>
        )}
      </div>
    </div>
  );
}

function finishPairing(): void {
  if (location.hash.includes("?")) location.replace("#setup");
}

function ManualPairForm({
  busy,
  setBusy,
}: {
  busy: boolean;
  setBusy: (value: boolean) => void;
}): React.ReactElement {
  const { t } = useI18n();
  const [code, setCode] = useState("");
  const [error, setError] = useState<MessageKey>();
  const submit = async (value: string): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      const result = await pair(value);
      if (result.ok) {
        finishPairing();
        return;
      }
      setError(
        result.reason === "offline"
          ? "pairOffline"
          : result.reason === "invalid"
            ? "pairInvalid"
            : "pairFailed",
      );
    } catch {
      setError("pairFailed");
    } finally {
      setBusy(false);
      setCode("");
    }
  };
  const digit = (index: number): string => t("pairCodeDigit", { index, count: 6 });
  return (
    <Field invalid={error !== undefined}>
      <FieldLabel>{t("pairCodeLabel")}</FieldLabel>
      <div className="flex w-full items-center gap-2 px-0.5">
        <OTPField
          className="min-w-0 gap-[4px] sm:gap-2"
          disabled={busy}
          length={6}
          onValueChange={setCode}
          onValueComplete={(value) => void submit(value)}
          size="lg"
          value={code}
        >
          <OTPFieldInput />
          <OTPFieldInput aria-label={digit(2)} />
          <OTPFieldInput aria-label={digit(3)} />
          <OTPFieldSeparator />
          <OTPFieldInput aria-label={digit(4)} />
          <OTPFieldInput aria-label={digit(5)} />
          <OTPFieldInput aria-label={digit(6)} />
        </OTPField>
        {busy && <Spinner className="size-4 shrink-0 text-muted-foreground" />}
      </div>
      {error && <FieldError match>{t(error)}</FieldError>}
    </Field>
  );
}

type PairProposal = {
  sid: string;
  proposalId: string;
  client: PairV1Client;
};

function PairV1Flow({
  discovery,
  targetSid,
  rejectedReason,
  retry,
  setRetry,
}: {
  discovery?: PairDiscovery;
  targetSid: string | null;
  rejectedReason?: string;
  retry?: PairProposal;
  setRetry: (value: PairProposal | undefined) => void;
}): React.ReactElement {
  const { t } = useI18n();
  const [proposal, setProposal] = useState<PairProposal>();
  const [busy, setBusy] = useState(false);
  const [manual, setManual] = useState(false);
  const [error, setError] = useState<MessageKey>();
  const autoProposedSid = useRef("");

  const initiateProposal = useCallback(async (disc: PairDiscovery): Promise<void> => {
    try {
      const browser = isFirefox ? "firefox" : "chrome";
      const client = await startPairV1(disc, location.origin, browser);
      const res = await proposePairV1(disc, client, version);
      if (res.ok) {
        setProposal({ sid: disc.sid, proposalId: res.proposalId, client });
      } else {
        setError(
          res.reason === "busy"
            ? "pairBusy"
            : res.reason === "offline"
              ? "pairOffline"
              : "pairEnded",
        );
      }
    } catch {
      setError("pairFailed");
    } finally {
      setBusy(false);
    }
  }, []);

  // Auto-initiate when launched via /pair/launch?sid=<sid> matching discovery.
  const auto = !!targetSid && targetSid === discovery?.sid && !proposal && !retry && !error;
  useEffect(() => {
    if (auto && discovery && !busy && autoProposedSid.current !== discovery.sid) {
      autoProposedSid.current = discovery.sid;
      void initiateProposal(discovery);
    }
  }, [discovery, auto, busy, initiateProposal]);

  // Poll claim while a Pair v1 proposal awaits terminal confirmation.
  useEffect(() => {
    if (!proposal || manual) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const poll = async (): Promise<void> => {
      const res = await claimPairV1(
        proposal.sid,
        proposal.proposalId,
        proposal.client,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      if (res.state === "pending") {
        timer = setTimeout(() => void poll(), 700);
      } else if (res.state === "paired") {
        finishPairing();
      } else if (res.state === "retryable" || (res.state === "offline" && retry)) {
        // A lost response leaves the original approval uncertain. Only offer
        // another manual retry if the same session is still advertised.
        setRetry(proposal);
        setProposal(undefined);
      } else {
        setRetry(undefined);
        setError(res.state === "rejected" ? "pairEnded" : "pairFailed");
        setProposal(undefined);
      }
    };
    timer = setTimeout(() => void poll(), 700);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [proposal, manual, retry, setRetry]);

  if (proposal && !manual) {
    if (retry) {
      return (
        <p className="flex items-center gap-2 text-sm" role="status">
          <Spinner className="size-4 text-muted-foreground" />
          {t("pairSaving")}
        </p>
      );
    }
    return (
      <div className="space-y-3">
        <div className="divide-y divide-border border border-border bg-(--omw-rail)">
          <div className="flex flex-wrap items-center justify-between gap-x-2 px-4 py-2 text-xs">
            <span className="text-muted-foreground">{t("pairV1SasLabel")}</span>
            <span className="font-mono text-[11px] text-muted-foreground">
              {t("pairV1OriginBound")}
            </span>
          </div>
          <div className="flex flex-wrap items-center justify-between px-4 py-3">
            <div
              className="whitespace-nowrap font-mono text-[26px] font-semibold tracking-[0.14em] tabular-nums"
              role="status"
            >
              {proposal.client.sas}
            </div>
            <Spinner className="size-4 text-muted-foreground" />
          </div>
        </div>
        <p className="text-xs text-muted-foreground">{t("pairV1Waiting")}</p>
        <Button
          className="h-auto min-h-7 max-w-full whitespace-normal"
          onClick={() => setManual(true)}
          size="xs"
          variant="ghost"
        >
          {t("pairV1UseManual")}
        </Button>
        <AgentPromptBox
          prompt={t("setupPairPromptProposal")}
          statusNote={t("setupPairStateProposal")}
        />
      </div>
    );
  }

  const request = retry ?? proposal;
  const canResume = !!request && request.sid === discovery?.sid;
  const message = retry ? (canResume ? "pairSaveFailed" : "pairEnded") : error;
  const retrySave = message === "pairSaveFailed";
  return (
    <div className="space-y-3">
      {message && (
        <p className="text-destructive text-sm" role="alert">
          {t(message)}
        </p>
      )}
      {discovery && (
        <div className="border border-border bg-(--omw-rail) px-4 py-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium text-foreground">{t("pairDiscoverTitle")}</span>
            <span className="font-mono text-[11px] text-live-ink tabular-nums">
              {discovery.expires_in_seconds}s
            </span>
          </div>
          {!canResume && <p className="mt-1 text-muted-foreground">{t("pairDiscoverBody")}</p>}
          <div className="mt-3">
            <Button
              className="h-auto min-h-8 max-w-full whitespace-normal sm:min-h-7"
              disabled={busy || auto}
              onClick={() => {
                setManual(false);
                if (canResume) return setProposal(request);
                setRetry(undefined);
                setError(undefined);
                setProposal(undefined);
                setBusy(true);
                void initiateProposal(discovery);
              }}
              size="sm"
            >
              <KeyRoundIcon aria-hidden />
              {t(retrySave ? "pairRetrySave" : canResume ? "pairV1UseAuto" : "pairV1Start")}
            </Button>
          </div>
        </div>
      )}
      <p className="text-sm">{t("stepPairBody")}</p>
      {!discovery && <CommandRow command="omw pair --code" />}
      <ManualPairForm busy={busy || auto} setBusy={setBusy} />
      {rejectedReason && <p className="text-destructive text-sm">{rejectedReason}</p>}
      {discovery ? (
        <AgentPromptBox
          prompt={t(retrySave ? "setupPairPromptRetry" : "setupPairPromptDiscovered")}
          statusNote={t("setupPairStateDiscovered")}
        />
      ) : (
        <AgentPromptBox
          prompt={
            rejectedReason
              ? t("setupPairPromptRejected", { reason: rejectedReason })
              : t("setupPairPromptWaiting", { browser: isFirefox ? "Firefox" : "Chrome" })
          }
          statusNote={rejectedReason ? t("setupPairStateRejected") : t("setupPairStateWaiting")}
        />
      )}
    </div>
  );
}

export function Setup(): React.ReactElement {
  const { t } = useI18n();
  const connection = useConnection();
  const token = useToken();
  const { entries: skills, error: skillError, loading: skillsLoading, refresh } = useSkills(token);
  const params = new URLSearchParams(location.hash.split("?")[1]);
  const targetSid = params.get("sid");
  const connected =
    !targetSid &&
    !params.has("repair") &&
    (connection?.state === "connected" || connection?.state === "paused");
  const daemon = useDaemon(!connected);
  // A missed daemon poll unmounts the step. Keep only the approved retry here.
  const [retry, setRetry] = useState<PairProposal>();
  const [scripts, requestScripts] = useUserScripts();
  if (connected && retry) setRetry(undefined);
  const done = [
    connected || daemon?.running === true,
    connected,
    ...(isFirefox ? [scripts === true] : []),
  ];
  const states: StepState[] = [];
  let open = false;
  for (const finished of done) {
    states.push(finished ? "done" : open ? "upcoming" : "current");
    if (!finished) open = true;
  }
  const tryState: StepState = open ? "upcoming" : "current";
  const total = done.length + 1;
  const finished = done.filter(Boolean).length + (open ? 0 : 1);

  const browserName = isFirefox ? "Firefox" : "Chrome";
  const browserFlag = isFirefox ? "--browser firefox" : "--browser chrome";
  const rejectedReason =
    connection?.state === "rejected"
      ? t(connection.versions ? peerMessage(connection.versions) : "pairRejected")
      : undefined;

  return (
    <>
      <PageTitle
        meta={t(connected ? "paired" : daemon?.running ? "daemonRunning" : "waitingDaemon")}
        title={t("setupTitle")}
      >
        <Progress
          className="mt-3 flex-row items-center gap-3"
          getAriaValueText={() => t("setupProgress", { done: finished, total })}
          max={total}
          value={finished}
        >
          <ProgressTrack className="h-1 min-w-0 max-w-48 bg-muted">
            <ProgressIndicator className="transition-transform duration-200 motion-reduce:transition-none" />
          </ProgressTrack>
          <ProgressLabel className="shrink-0 font-medium type-caption text-muted-foreground tabular-nums">
            {t("setupProgress", { done: finished, total })}
          </ProgressLabel>
        </Progress>
      </PageTitle>
      <Steps>
        <Step
          busy={!daemon?.running}
          index={1}
          state={states[0]!}
          summary={t("daemonRunning")}
          title={t("stepDaemon")}
        >
          <p className="text-sm">{t("stepDaemonBody")}</p>
          <CommandRow command="omw setup" />
          <p className="text-muted-foreground text-xs">{t("stepDaemonService")}</p>
          <AgentPromptBox
            prompt={t("setupDaemonPrompt")}
            statusNote={t("setupDaemonStateOffline")}
          />
        </Step>
        <Step index={2} state={states[1]!} summary={t("paired")} title={t("stepPair")}>
          <PairV1Flow
            discovery={daemon?.pairing}
            retry={retry}
            setRetry={setRetry}
            targetSid={targetSid}
            rejectedReason={rejectedReason}
          />
        </Step>
        {isFirefox && (
          <Step index={3} state={states[2]!} summary={t("scriptsAllowed")} title={t("stepScripts")}>
            <p className="text-sm">{t("stepScriptsBody")}</p>
            <div>
              <Button
                className="h-auto min-h-8 max-w-full whitespace-normal sm:min-h-7"
                id="user-scripts"
                onClick={requestScripts}
                size="sm"
              >
                {t("allowScripts")}
              </Button>
            </div>
            <AgentPromptBox
              prompt={t("setupScriptsPrompt")}
              statusNote={t("setupScriptsStatePending")}
            />
          </Step>
        )}
        <Step index={total} state={tryState} title={t("stepTry")}>
          <div className="divide-y divide-border border-y border-border bg-(--omw-rail)">
            <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 text-xs">
              <span className="font-medium">{t("skillsTitle")}</span>
              <Button
                className="max-w-full whitespace-normal max-sm:h-auto max-sm:min-h-7 max-sm:px-1 max-sm:text-xs"
                disabled={!token || skillsLoading}
                onClick={() => void refresh()}
                size="xs"
                variant="ghost"
              >
                <RefreshCwIcon aria-hidden className="size-[14px]" />
                {t("skillsRefresh")}
              </Button>
            </div>
            {skillError && (
              <p className="px-3 py-2 text-destructive text-xs" role="alert">
                {t(skillError)}
              </p>
            )}
            {skillsLoading && (
              <p className="px-3 py-2 text-xs" role="status">
                {t("skillsLoading")}
              </p>
            )}
            {skills?.map((sk) => (
              <div
                className="flex items-center justify-between gap-3 px-3 py-2 text-xs"
                key={sk.dir}
              >
                <div className="min-w-0">
                  <div className="font-medium">{sk.client}</div>
                  <div
                    className="truncate font-mono text-[11px] text-muted-foreground"
                    title={sk.dir}
                  >
                    {sk.dir}
                  </div>
                </div>
                <span className="shrink-0 font-mono text-success tabular-nums">v{sk.version}</span>
              </div>
            ))}
          </div>
          {skills?.length === 0 && (
            <>
              <p className="text-sm">{t("stepTryBody")}</p>
              <CommandRow command="omw setup --skills" />
            </>
          )}
          {skills && (
            <AgentPromptBox
              prompt={
                skills.length
                  ? t("setupTryPromptReady", { browserFlag })
                  : t("setupTryPromptNoSkills", { browser: browserName })
              }
              statusNote={
                skills.length
                  ? t("setupTryStateReady", { count: skills.length })
                  : t("setupTryStateNoSkills")
              }
            />
          )}
          <p className="text-sm">{t("stepTryPrompt")}</p>
          <PromptExamples />
          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <p className="flex items-center gap-2 font-medium text-sm text-success">
              <CheckIcon aria-hidden className="size-4" />
              {t(connection?.state === "paused" ? "state_paused" : "setupDone")}
            </p>
            <Button onClick={() => (location.hash = "#settings")} size="sm" variant="outline">
              {t("navSettings")}
            </Button>
          </div>
        </Step>
      </Steps>
    </>
  );
}
