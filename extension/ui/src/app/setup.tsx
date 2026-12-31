import { startPairV1, type PairDiscovery, type PairV1Client } from "@ext/channel.ts";
import {
  claimPairV1,
  pair,
  peerMessage,
  proposePairV1,
  readPingDiscovery,
  refreshSkillsStatus,
} from "@ext/status.ts";
import { CheckIcon, CopyIcon, KeyRoundIcon, RefreshCwIcon, TerminalIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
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

type PairSubState =
  | { kind: "waiting" }
  | { kind: "discovered"; seconds: number }
  | { kind: "proposal"; sas: string };

// Flat 1px architectural card showing live state diagnosis and a one-click copyable Agent prompt.
function AgentPromptBox({
  statusNote,
  prompt,
}: {
  statusNote: string;
  prompt: string;
}): React.ReactElement {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);

  const copyPrompt = async (): Promise<void> => {
    await navigator.clipboard.writeText(prompt);
    setCopied(true);
  };

  return (
    <div className="border border-border bg-(--omw-rail)">
      <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-1.5">
        <span className="flex items-center gap-1.5 font-mono text-[11px] font-medium text-muted-foreground">
          <TerminalIcon aria-hidden className="size-3.5" />
          {t("setupAgentPromptTitle")}
        </span>
        <Button onClick={() => void copyPrompt()} size="xs" variant="outline">
          {copied ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
          {copied ? t("copied") : t("copyPrompt")}
        </Button>
      </div>
      <div className="space-y-2 p-3">
        <p className="text-xs leading-5 text-muted-foreground">{statusNote}</p>
        <p className="select-all border border-border bg-background px-3 py-2 font-mono text-xs leading-5 text-foreground">
          {prompt}
        </p>
      </div>
    </div>
  );
}

function ManualPairForm(): React.ReactElement {
  const { t } = useI18n();
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const submit = async (value: string): Promise<void> => {
    setBusy(true);
    setError(undefined);
    const result = await pair(value);
    setBusy(false);
    if (!result.ok) {
      setError(t(result.reason === "offline" ? "pairOffline" : "pairInvalid"));
      setCode("");
    }
  };
  const digit = (index: number): string => t("pairCodeDigit", { index, count: 6 });
  return (
    <Field invalid={error !== undefined}>
      <FieldLabel>{t("pairCodeLabel")}</FieldLabel>
      <div className="flex items-center gap-3">
        <OTPField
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
        {busy && <Spinner className="size-4 text-muted-foreground" />}
      </div>
      {error && <FieldError match>{error}</FieldError>}
    </Field>
  );
}

function launchedSid(): string {
  const qIndex = location.hash.indexOf("?");
  if (qIndex < 0) return "";
  return new URLSearchParams(location.hash.slice(qIndex + 1)).get("sid") ?? "";
}

function PairV1Flow({
  daemonReady,
  connected,
  onPairState,
}: {
  daemonReady: boolean;
  connected: boolean;
  onPairState: (state: PairSubState) => void;
}): React.ReactElement {
  const { t } = useI18n();
  const [discovery, setDiscovery] = useState<PairDiscovery>();
  const [proposal, setProposal] = useState<{
    sid: string;
    proposalId: string;
    client: PairV1Client;
  }>();
  const [busy, setBusy] = useState(false);
  const autoProposedSid = useRef("");

  // Poll GET /ping for active Pair v1 discovery metadata when daemon is ready & unpaired.
  useEffect(() => {
    if (!daemonReady || connected) return;
    let active = true;
    const poll = async (): Promise<void> => {
      const next = await readPingDiscovery();
      if (!active) return;
      setDiscovery(next);
      if (!next) {
        setProposal(undefined);
      }
    };
    void poll();
    const timer = setInterval(() => void poll(), 1500);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [daemonReady, connected]);

  useEffect(() => {
    if (proposal) {
      onPairState({ kind: "proposal", sas: proposal.client.sas });
    } else if (discovery) {
      onPairState({ kind: "discovered", seconds: discovery.expires_in_seconds });
    } else {
      onPairState({ kind: "waiting" });
    }
  }, [proposal, discovery, onPairState]);

  const initiateProposal = async (disc: PairDiscovery): Promise<void> => {
    setBusy(true);
    try {
      const browser = isFirefox ? "firefox" : "chrome";
      const client = await startPairV1(disc, location.origin, browser);
      const res = await proposePairV1(disc, client, version);
      if (res.ok) {
        setProposal({ sid: disc.sid, proposalId: res.proposalId, client });
      }
    } finally {
      setBusy(false);
    }
  };

  // Auto-initiate when launched via /pair/launch?sid=<sid> matching discovery.
  useEffect(() => {
    const targetSid = launchedSid();
    if (!targetSid || !discovery || proposal || busy || connected) return;
    if (discovery.sid === targetSid && autoProposedSid.current !== targetSid) {
      autoProposedSid.current = targetSid;
      void initiateProposal(discovery);
    }
  }, [discovery, proposal, busy, connected]);

  // Poll claim while a Pair v1 proposal awaits terminal confirmation.
  useEffect(() => {
    if (!proposal || connected) return;
    let active = true;
    const poll = async (): Promise<void> => {
      const res = await claimPairV1(proposal.sid, proposal.proposalId, proposal.client);
      if (!active) return;
      if (res.state === "failed") {
        setProposal(undefined);
      }
    };
    const timer = setInterval(() => void poll(), 700);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [proposal, connected]);

  if (proposal) {
    return (
      <div className="space-y-3">
        <div className="divide-y divide-border border border-border bg-(--omw-rail)">
          <div className="flex items-center justify-between px-4 py-2 text-xs">
            <span className="text-muted-foreground">{t("pairV1SasLabel")}</span>
            <span className="font-mono text-[11px] text-muted-foreground">
              {t("pairV1OriginBound")}
            </span>
          </div>
          <div className="flex items-center justify-between px-4 py-3">
            <div className="font-mono text-[26px] font-semibold tracking-[0.14em] tabular-nums">
              {proposal.client.sas}
            </div>
            <Spinner className="size-4 text-muted-foreground" />
          </div>
        </div>
        <p className="text-xs text-muted-foreground">{t("pairV1Waiting")}</p>
        <Button onClick={() => setProposal(undefined)} size="xs" variant="ghost">
          {t("pairV1UseManual")}
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {discovery && (
        <div className="border border-border bg-(--omw-rail) px-4 py-3 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium text-foreground">{t("pairDiscoverTitle")}</span>
            <span className="font-mono text-[11px] text-live-ink tabular-nums">
              {discovery.expires_in_seconds}s
            </span>
          </div>
          <p className="mt-1 text-muted-foreground">{t("pairDiscoverBody")}</p>
          <div className="mt-3">
            <Button disabled={busy} onClick={() => void initiateProposal(discovery)} size="sm">
              <KeyRoundIcon aria-hidden />
              {t("pairV1Start")}
            </Button>
          </div>
        </div>
      )}
      <p className="text-sm">{t("stepPairBody")}</p>
      <CommandRow command="omw pair" />
      <ManualPairForm />
    </div>
  );
}

export function Setup(): React.ReactElement {
  const { t } = useI18n();
  const connection = useConnection();
  const token = useToken();
  const [skills, reloadSkills] = useSkills(token);
  const [pairState, setPairState] = useState<PairSubState>({ kind: "waiting" });
  const connected = connection?.state === "connected" || connection?.state === "paused";
  const daemon = useDaemon(!connected);
  const [scripts, requestScripts] = useUserScripts();
  const done = [connected || daemon === true, connected, ...(isFirefox ? [scripts === true] : [])];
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

  const pairStatusNote = rejectedReason
    ? t("setupPairStateRejected", { reason: rejectedReason })
    : pairState.kind === "proposal"
      ? t("setupPairStateProposal", { sas: pairState.sas })
      : pairState.kind === "discovered"
        ? t("setupPairStateDiscovered", { seconds: pairState.seconds })
        : t("setupPairStateWaiting");

  const pairPrompt = rejectedReason
    ? t("setupPairPromptRejected", { reason: rejectedReason })
    : pairState.kind === "proposal"
      ? t("setupPairPromptProposal", { sas: pairState.sas })
      : pairState.kind === "discovered"
        ? t("setupPairPromptDiscovered", { seconds: pairState.seconds })
        : t("setupPairPromptWaiting", { browser: browserName });

  const tryHasSkills = Boolean(skills && skills.length > 0);
  const daemonLabel = connection?.versions?.daemon ?? version;
  const tryStatusNote = tryHasSkills
    ? t("setupTryStateReady", {
        count: skills?.length ?? 0,
        daemon: daemonLabel,
        suite: t("channelSuiteValue"),
      })
    : t("setupTryStateNoSkills");
  const tryPrompt = tryHasSkills
    ? t("setupTryPromptReady", { browserFlag })
    : t("setupTryPromptNoSkills", { browser: browserName });

  return (
    <>
      <PageTitle meta={connected ? t("paired") : t("waitingDaemon")} title={t("setupTitle")}>
        <Progress
          className="mt-3 flex-row items-center gap-3"
          getAriaValueText={() => t("setupProgress", { done: finished, total })}
          max={total}
          value={finished}
        >
          <ProgressTrack className="h-1 max-w-48 bg-muted">
            <ProgressIndicator />
          </ProgressTrack>
          <ProgressLabel className="font-medium type-caption text-muted-foreground tabular-nums">
            {t("setupProgress", { done: finished, total })}
          </ProgressLabel>
        </Progress>
      </PageTitle>
      <Steps>
        <Step
          busy={daemon !== true}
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
            connected={connected}
            daemonReady={daemon === true || connected}
            onPairState={setPairState}
          />
          {rejectedReason && <p className="text-destructive text-sm">{rejectedReason}</p>}
          <AgentPromptBox prompt={pairPrompt} statusNote={pairStatusNote} />
        </Step>
        {isFirefox && (
          <Step index={3} state={states[2]!} summary={t("scriptsAllowed")} title={t("stepScripts")}>
            <p className="text-sm">{t("stepScriptsBody")}</p>
            <div>
              <Button id="user-scripts" onClick={requestScripts} size="sm">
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
          {tryHasSkills ? (
            <div className="divide-y divide-border border border-border bg-(--omw-rail)">
              <div className="flex items-center justify-between px-3 py-1.5 text-xs">
                <span className="font-medium">{t("skillsTitle")}</span>
                <Button
                  onClick={() => {
                    if (token) void refreshSkillsStatus(token).then(reloadSkills);
                  }}
                  size="xs"
                  variant="ghost"
                >
                  <RefreshCwIcon aria-hidden />
                  {t("skillsRefresh")}
                </Button>
              </div>
              {skills!.map((sk) => (
                <div
                  className="flex items-center justify-between gap-3 px-3 py-2 text-xs"
                  key={sk.dir}
                >
                  <div className="min-w-0">
                    <div className="font-medium">{sk.client}</div>
                    <div className="truncate font-mono text-[11px] text-muted-foreground">
                      {sk.dir}
                    </div>
                  </div>
                  <span className="font-mono text-success tabular-nums">v{sk.version}</span>
                </div>
              ))}
            </div>
          ) : (
            <>
              <p className="text-sm">{t("stepTryBody")}</p>
              <CommandRow command="omw setup --skills" />
            </>
          )}
          <AgentPromptBox prompt={tryPrompt} statusNote={tryStatusNote} />
          <p className="text-sm">{t("stepTryPrompt")}</p>
          <PromptExamples />
          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <p className="flex items-center gap-2 font-medium text-sm text-success">
              <CheckIcon aria-hidden className="size-4" />
              {t("setupDone")}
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
