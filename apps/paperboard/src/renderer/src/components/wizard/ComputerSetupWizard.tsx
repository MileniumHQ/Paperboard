import { type Component, createSignal, createEffect, createMemo, on, Show, For, Index, onCleanup, batch } from "solid-js";
import {
    PaperWizard,
    PaperWizardStep,
    PaperSelector,
    PaperSelectorItem,
    PaperInput,
    PaperFlex,
    PaperQuote,
    PaperText,
    PaperButton,
    PaperError,
    PaperLoader,
    PaperLoaderGroup,
    PaperList,
    PaperListItem,
    useWizard,
    createRead,
    showError,
    showToast,
} from "@mileniumhq/paperui";
import {
    computersApi as computers,
    computerSetupApi,
    discoveryApi,
    logToMain,
    type ComputerSetupState,
    type DiscoveredComputer,
    type SetupStep,
} from "../../lib/shell";
import frameStyles from "./wizardFrame.module.css";
import { DAEMON_PORT } from "../../lib/daemonPort";
import { errorMessage } from "@mileniumhq/paperapi";
import PairingProgress from "../computer/PairingProgress";
import type { PairingState } from "../../../../shared/shellContract";

export interface ComputerSetupWizardProps {
    onClose: () => void;
}

// the wizard's steps; a listed computer skips DETAILS, and one without SSH skips SETUP
const CHOOSE = 0;
const DETAILS = 1;
const SETUP = 2;
const CODE = 3;
// the others it adds, then all of them pairing: only when there are more than the two
const PAIRING = 4;

export const ComputerSetupWizard: Component<ComputerSetupWizardProps> = (
    props,
) => {
    // nothing is chosen until the person chooses, or a computer is found
    const [method, setMethod] = createSignal("");
    const [host, setHost] = createSignal("");
    const [port, setPort] = createSignal(String(DAEMON_PORT));
    const [name, setName] = createSignal("");
    const [code, setCode] = createSignal("");

    const [isPairing, setIsPairing] = createSignal(false);
    const [pairError, setPairError] = createSignal("");

    // nearby computers: each update is the whole list again; reconciled by
    // id, a computer already listed keeps its row. A list that couldn't be
    // read says why; one can still be added by address
    const discovery = createRead(() => discoveryApi.list().then((list) => list ?? []), {
        follow: (land) => discoveryApi.onChanged((list) => land(list ?? [])),
    });
    const discovered = (): DiscoveredComputer[] => discovery.value() ?? [];
    const discoveryError = discovery.error;

    const suggestionKey = (c: { host: string; port: number }) =>
        `${c.host}:${c.port}`;

    let probeTimeout: ReturnType<typeof setTimeout> | undefined;
    let lastAutoName = "";
    // the address being checked; only the latest check answers for it: one
    // for an address that has since been changed is dropped, so Next can't
    // be enabled by a check of something other than what's typed
    const [checking, setChecking] = createSignal<{ host: string; port: string } | null>(null);
    // empty means the default; anything else is checked as typed
    const probe = createRead(({ host, port }) => computers.probe(host, port === "" ? undefined : port), { source: checking });
    // whether SSH answers there too: then the computer is set up over SSH
    const ssh = createRead(({ host }) => computerSetupApi.sshCheck(host), { source: checking });
    const sshAvailable = () => !ssh.loading() && ssh.error() === null && ssh.value()?.ssh === true;
    // the address being checked, said while it is: Next waits for it
    const Checking: Component = () => (
        <Show when={deciding()}>
            <PaperLoaderGroup aria-live="polite">
                <PaperLoader loaderStatus="indeterminate" label={`Checking ${checking()?.host ?? host().trim()}...`} />
            </PaperLoaderGroup>
        </Show>
    );
    // a check that can't run (an ssh config it can't read) says why where the
    // address is, for as long as it holds, or SSH setup would just not be offered
    const SshProblem: Component = () => (
        <Show when={ssh.error()}>
            {(err) => <PaperError title="Couldn't check for SSH" error={err()} />}
        </Show>
    );
    const answered = () => !probe.loading() && (probe.value() !== undefined || probe.error() !== null);
    const isReachable = () => answered() && !probe.error() && Boolean(probe.value()?.reachable);
    const probeUnreachable = () => answered() && !isReachable();
    // a server that answers can be paired by its code; an older one can't be,
    // and is set up over SSH, which updates it
    const pairsByCode = () => isReachable() && !probe.value()?.older;
    // where the computer goes from here is known once both checks are: SSH comes first
    const decided = () => answered() && !ssh.loading();
    // what's typed is being checked, from the pause in typing until it's known
    const [typing, setTyping] = createSignal(false);
    const deciding = () => typing() || (checking() !== null && !decided());
    // the probe's typed error carries the real reason (refused / timeout /
    // unknown host); losing it turned every failure into "check the address"
    const probeDetail = () => probe.error() ?? probe.value()?.error ?? "";
    // no address was reached, so the port is left out of the message
    const unreachableWords = () =>
        `Can't reach ${host().trim()}${probeInvalid() ? "" : `:${port().trim() || DAEMON_PORT}`}${probeDetail() ? `. ${probeDetail()}` : ""}`;
    const probeInvalid = () => !probe.error() && probe.value()?.invalidAddress === true;
    // why the computer can't be added from here, under its address
    const addressProblem = () => {
        if (!decided() || sshAvailable()) return undefined;
        const older = isReachable() ? probe.value()?.older : undefined;
        if (older) return `${host().trim()} runs an older Paperboard Server (${older}). Update it there with npx @mileniumhq/paperboard install-service, then try again`;
        return probeUnreachable() ? unreachableWords() : undefined;
    };
    // a computer that answers names itself, unless a name was typed
    createEffect(on(probe.value, (res) => {
        if (!res?.reachable) return;
        const rawName = (res.hostname || checking()?.host || "").replace(/\.local$/i, "").trim();
        if (!name().trim() || name() === lastAutoName) {
            setName(rawName);
            lastAutoName = rawName;
        }
    }));

    // the probe timer must not fire past this component's lifecycle
    onCleanup(() => clearTimeout(probeTimeout));

    /** forgets the last check, and checks `target` (trimmed) when there is one */
    const probeTarget = (target: { host: string; port: string } | null) => {
        clearTimeout(probeTimeout);
        setTyping(false);
        setChecking(null);
        probe.set(undefined);
        ssh.set(undefined);
        const host = target?.host.trim();
        if (host) setChecking({ host, port: target!.port.trim() });
    };
    // an address being typed is checked once the typing pauses
    const probeTyped = (targetHost: string, targetPort: string) => {
        probeTarget(null);
        if (targetHost.trim().length < 3) return;
        setTyping(true);
        probeTimeout = setTimeout(() => probeTarget({ host: targetHost, port: targetPort }), 400);
    };

    // an address typed with its port ("192.168.1.50:45464", "[::1]:45464"),
    // as `papercrane pair` prints it, fills both fields
    const handleIpInput = (val: string) => {
        const withPort = /^\s*(\[[^\]]*\]|[^:\s]+):(\d{1,5})\s*$/.exec(val);
        if (withPort) {
            setHost(withPort[1]!);
            setPort(withPort[2]!);
            probeTyped(withPort[1]!, withPort[2]!);
            return;
        }
        setHost(val);
        probeTyped(val, port());
    };

    const handlePortInput = (val: string) => {
        setPort(val);
        probeTyped(host(), val);
    };

    // the code as the daemon prints it: two groups of three digits
    const handleCodeInput = (field: HTMLInputElement) => {
        const digits = field.value.replace(/\D/g, "").slice(0, 6);
        const grouped = digits.length > 3 ? `${digits.slice(0, 3)} ${digits.slice(3)}` : digits;
        // a key that changes nothing (a letter) is taken back out of the field too
        field.value = grouped;
        setCode(grouped);
    };

    // ── setting up over SSH ──
    const [setup, setSetup] = createSignal<ComputerSetupState | null>(null);
    const [username, setUsername] = createSignal("");
    const [password, setPassword] = createSignal("");
    const [signingIn, setSigningIn] = createSignal(false);
    // why the pairing code is the way left, shown on the code step
    const [codeHint, setCodeHint] = createSignal("");
    let jobId: string | null = null;
    // a start the wizard has since left (or started again) is cancelled when it answers
    let startToken = 0;
    // pushes that came before the start's answer named their job: the newest is kept
    let early: ComputerSetupState | null = null;
    // the newer state of the job this wizard started; anything else goes nowhere
    const take = (state: ComputerSetupState) => {
        if (state.jobId !== jobId) return;
        const shown = setup();
        if (shown?.jobId === state.jobId && shown.revision >= state.revision) return;
        setSetup(state);
    };
    onCleanup(computerSetupApi.onChanged((state) => {
        if (jobId === null && startToken > 0 && (!early || early.jobId !== state.jobId || early.revision < state.revision)) early = state;
        take(state);
    }));
    const cancelJob = (id: string) => {
        void computerSetupApi.cancel(id).catch((err) => showError("Couldn't stop setting up the computer", err));
    };
    const startSetup = () => {
        const token = ++startToken;
        jobId = null;
        early = null;
        batch(() => {
            setSetup(null);
            setPassword("");
            // each computer asks with its own account (its ~/.ssh/config User)
            setUsername("");
            setSigningIn(false);
        });
        const target = host().trim();
        computerSetupApi.start(target, Number(port().trim() || DAEMON_PORT)).then(
            (started) => {
                if (token !== startToken) return cancelJob(started.jobId);
                jobId = started.jobId;
                take(started);
                if (early) take(early);
                early = null;
            },
            (err) => {
                if (token !== startToken) return;
                setSetup({ jobId: "", revision: 0, host: target, steps: [], signIn: null, alsoAdds: null, result: { failed: errorMessage(err) } });
            },
        );
    };
    const stopSetup = () => {
        startToken++;
        early = null;
        setSetup(null);
        if (!jobId) return;
        const id = jobId;
        jobId = null;
        cancelJob(id);
    };
    onCleanup(stopSetup);
    const waitsForSignIn = (step: SetupStep) => step.id === "signIn" && Boolean(setup()?.signIn) && !signingIn();
    const signIn = async () => {
        const state = setup();
        if (!state?.signIn || !jobId) return;
        setSigningIn(true);
        try {
            await computerSetupApi.signIn(jobId, username().trim(), password());
            setPassword("");
        } finally {
            setSigningIn(false);
        }
    };
    // what stopped the setup, when something did
    const failure = () => {
        const result = setup()?.result;
        return result && "failed" in result ? result.failed : null;
    };
    createEffect(on(() => setup()?.signIn?.username, (asked) => {
        if (asked !== undefined && !username()) setUsername(asked);
    }));

    const canProceedFromStep2 = () => {
        return code().replace(/\s+/g, "").length === 6 && !isPairing();
    };

    // a pairing can outlast the wizard: its answer then closes nothing, and asks nothing
    let gone = false;
    onCleanup(() => (gone = true));
    const close = () => {
        if (!gone) props.onClose();
    };

    // once a computer is added: all of them, while they pair with each other
    const [pairing, setPairing] = createSignal<PairingState[] | null>(null);
    // the others the computer is paired with, shown before anything is added
    const [adds, setAdds] = createSignal<{ names: string[]; add: () => void; leave: () => void } | null>(null);
    onCleanup(() => adds()?.leave());
    const dontAdd = () => {
        adds()?.leave();
        setAdds(null);
        close();
    };
    // the wizard's last step stands from the first question until it closes
    const closing = createMemo<boolean>((was) => was || adds() !== null || pairing() !== null, false);
    const askToAdd = (ask: string, names: string[]) => {
        const leave = () => void computers.answerPairing(ask, false).catch((err) => showError("Couldn't stop pairing", err));
        if (gone) return leave();
        setAdds({
            names,
            add: () => {
                setAdds(null);
                computers.answerPairing(ask, true).then(
                    (paired) => (paired ? finishWith(paired) : close()),
                    (err) => {
                        logToMain("error", "Pairing a computer failed:", err);
                        showError("Couldn't add the computers", err);
                        close();
                    },
                );
            },
            leave,
        });
        goTo?.(PAIRING);
    };
    const finishWith = async (paired: { notice?: string }) => {
        // said where it outlives the wizard
        if (paired.notice) showToast({ variant: "warning", title: `${name().trim() || host()} is added`, message: paired.notice });
        if (gone) return;
        let others: PairingState[];
        try {
            others = await computers.pairingStates();
        } catch (err) {
            showError("Couldn't see how the other computers are pairing", err);
            return close();
        }
        if (others.length < 2) return close();
        setPairing(others);
        goTo?.(PAIRING);
    };

    const handleFinish = async () => {
        if (pairing()) return props.onClose();
        const asked = adds();
        if (asked) return asked.add();
        setIsPairing(true);
        setPairError("");
        try {
            const res = await computers.pair(
                host().trim(),
                Number(port()) || DAEMON_PORT,
                code().trim(),
            );

            if ("ask" in res) askToAdd(res.ask, res.alsoAdds);
            else await finishWith(res);
        } catch (err) {
            logToMain("error", "Pairing a computer failed:", err);
            if (gone) showError(`Couldn't add ${name().trim() || host()}`, err);
            else setPairError(errorMessage(err));
        } finally {
            setIsPairing(false);
        }
    };

    const handleMethodChange = (val: string) => {
        setMethod(val);
        probeTarget(null);
        if (val === "custom") {
            setHost("");
            setPort(String(DAEMON_PORT));
            setName("");
            return;
        }
        const s = discovered().find((d) => suggestionKey(d) === val);
        if (s) {
            setHost(s.host);
            setPort(String(s.port));
            const cleanName = s.name.replace(/\.local$/i, "").trim();
            setName(cleanName || s.host);
            probeTarget({ host: s.host, port: String(s.port) });
        }
    };

    let hasAutoSelected = false;
    createEffect(on(() => [...discovered()], (list) => {
        if (list.length > 0 && !hasAutoSelected && method() === "" && !host()) {
            hasAutoSelected = true;
            const first = list[0];
            handleMethodChange(suggestionKey(first));
        }
    }));

    // the step after choosing the computer (and its address): SSH sets it up
    // and pairs it with no code to type, a server without SSH is paired by
    // its code, and one that can't be either says why under its address
    const afterAddress = () => (sshAvailable() ? SETUP : pairsByCode() ? CODE : DETAILS);
    // moves the wizard from outside it; set once it is up
    let goTo: ((step: number) => void) | undefined;

    // Routes the wizard's Next and Back: a listed computer skips its
    // address, and one without SSH skips the setup
    const WizardStepRouter: Component = () => {
        const wizard = useWizard();
        let previousStep = CHOOSE;

        if (!wizard) return null;
        const go = (to: number) => {
            previousStep = to;
            wizard.setCurrentStep(to);
        };
        goTo = go;
        // the step before the setup or the code: the address, or the list
        const beforeConnecting = () => (method() === "custom" ? DETAILS : CHOOSE);
        createEffect(on(wizard.currentStep, (step) => {
            const prev = previousStep;
            previousStep = step;
            // a move go() made itself: already routed
            if (step === prev) return;
            if (prev === SETUP) stopSetup();
            let to = step;
            if (step > prev) {
                if ((prev === CHOOSE && step === DETAILS && method() !== "custom") || (prev === DETAILS && step === SETUP)) to = afterAddress();
            } else if (step === DETAILS && method() !== "custom") to = CHOOSE;
            // back from the code passes the setup, which isn't run on the way
            else if (step === SETUP) to = beforeConnecting();
            if (to !== step) go(to);
            // a setup starts where the wizard lands on it, never on the way past it
            if (to === SETUP) startSetup();
        }));
        // it would add others too: leaving the wizard stops the setup, which adds nothing
        createEffect(on(() => setup()?.alsoAdds, (names) => {
            if (!names || !jobId) return;
            const id = jobId;
            setAdds({
                names,
                add: () => {
                    setAdds(null);
                    computerSetupApi.addOthers(id).catch((err) => {
                        showError("Couldn't add the computers", err);
                        close();
                    });
                },
                leave: () => undefined,
            });
            go(PAIRING);
        }));
        // the setup ends on its own: paired goes to the computer, the code is the way left goes to the code step
        createEffect(on(() => setup()?.result, (result) => {
            if (!result) return;
            // the setup is over: nothing is left to cancel
            jobId = null;
            if ("paired" in result) {
                void finishWith(result.paired);
            } else if (closing()) {
                // past the question there's no step to go back to
                showError("Couldn't add the computers", "failed" in result ? result.failed : result.useCode);
                close();
            } else if ("useCode" in result) {
                setCodeHint(result.useCode);
                go(CODE);
            }
        }));

        return null;
    };

    return (
        <PaperWizard
            onComplete={handleFinish}
            nextLabel={setup()?.signIn ? "Sign In" : undefined}
            finishLabel={pairing() ? "Done" : adds() ? "Add All" : closing() ? "Adding..." : "Add Computer"}
            finishVariant="success"
            class={frameStyles.wizard}
        >
            <WizardStepRouter />

            <PaperWizardStep index={CHOOSE} canProceed={method() === "custom" || (method() !== "" && decided())}>
                <PaperFlex center fullWidth fullHeight padding="full">
                    <PaperFlex
                        direction="column"
                        gap="full"
                        fullWidth
                        maxWidth="panel-small"
                    >
                        <PaperFlex direction="column" gap="half">
                            <PaperText preset="title">
                                Connect a Computer
                            </PaperText>
                            <PaperText preset="text">
                                Choose a computer found on your network, or
                                connect to one by its address.
                            </PaperText>
                        </PaperFlex>

                        <Show when={discoveryError()}>
                            <PaperQuote variant="warning" icon="wifi_find" title="Nearby computers not listed" role="alert">
                                {discoveryError()}. You can still connect by address.
                            </PaperQuote>
                        </Show>

                        <PaperSelector
                            name="connection-method"
                            value={method()}
                            onValueChange={(val) =>
                                handleMethodChange(String(val))
                            }
                        >
                            <For each={discovered()}>
                                {(s) => (
                                    <PaperSelectorItem
                                        value={suggestionKey(s)}
                                        icon={s.icon}
                                        description={`${s.host}:${s.port}`}
                                    >
                                        {s.name.replace(/\.local$/i, "")}
                                    </PaperSelectorItem>
                                )}
                            </For>
                            <PaperSelectorItem
                                value="custom"
                                icon="router"
                                description="Type the address of a computer that isn't listed."
                            >
                                Custom IP
                            </PaperSelectorItem>
                        </PaperSelector>

                        <Show when={!discoveryError() && discovered().length === 0}>
                            <PaperText preset="hint">
                                Looking for computers on your network. They show up here as they're found.
                            </PaperText>
                        </Show>
                        <Checking />
                    </PaperFlex>
                </PaperFlex>
            </PaperWizardStep>

            <PaperWizardStep index={DETAILS} canProceed={decided() && (pairsByCode() || sshAvailable())}>
                <PaperFlex center fullWidth fullHeight padding="full">
                    <PaperFlex
                        direction="column"
                        gap="full"
                        fullWidth
                        maxWidth="panel-small"
                    >
                        <PaperFlex direction="column" gap="half">
                            <PaperText preset="title">
                                Computer Details
                            </PaperText>
                            <PaperText preset="text">
                                Enter the address of a computer running
                                Paperboard Server, or one you can sign in to
                                over SSH to set it up.
                            </PaperText>
                        </PaperFlex>

                        <PaperFlex direction="column" gap="half">
                            <PaperInput
                                fullWidth
                                label="Computer address"
                                icon="language"
                                value={host()}
                                error={addressProblem()}
                                onInput={(e) =>
                                    handleIpInput(e.currentTarget.value)
                                }
                            />

                            <PaperInput
                                fullWidth
                                label="Paperboard Server port"
                                icon="numbers"
                                value={port()}
                                onInput={(e) =>
                                    handlePortInput(e.currentTarget.value)
                                }
                            />

                        </PaperFlex>
                        <Checking />
                        <SshProblem />
                    </PaperFlex>
                </PaperFlex>
            </PaperWizardStep>

            <PaperWizardStep
                index={SETUP}
                canProceed={Boolean(setup()?.signIn) && username().trim() !== "" && password() !== "" && !signingIn()}
                // Next is Sign In here; the setup moves on by itself once it is done
                onNext={() => {
                    void signIn().catch((err) => showError("Couldn't sign in over SSH", err));
                    return false;
                }}
            >
                <PaperFlex center fullWidth fullHeight padding="full">
                    <PaperFlex direction="column" gap="full" fullWidth maxWidth="panel-small">
                        {/* the steps say what it does; the dialog keeps its height for them */}
                        <PaperText preset="title">Setting Up {name() || host()}</PaperText>

                        <PaperLoaderGroup aria-live="polite">
                            {/* a step shows once it starts, so the sign-in form has room below the
                                ones under way; once it fails, only the step that failed stays beside
                                the error. Steps start in order, so a row keeps its place (and its
                                loader) as each push brings the steps again */}
                            <Index each={(setup()?.steps ?? []).filter((step) => (failure() ? step.status === "error" : step.status !== "waiting"))}>
                                {(step) => (
                                    <PaperLoader
                                        percent={step().percent}
                                        // a step that can't say how far it is spins; the sign-in waits for its form
                                        loaderStatus={waitsForSignIn(step()) ? "waiting" : step().status === "loading" && step().percent === undefined ? "indeterminate" : step().status}
                                        label={waitsForSignIn(step()) ? "Sign in" : step().status === "loading" ? `${step().label}...` : step().label}
                                    />
                                )}
                            </Index>
                        </PaperLoaderGroup>

                        <Show when={setup()?.signIn}>
                            {(asked) => (
                                <PaperFlex direction="column" gap="half">
                                    <PaperInput
                                        fullWidth
                                        label="Username"
                                        icon="person"
                                        autocomplete="username"
                                        value={username()}
                                        onInput={(e) => setUsername(e.currentTarget.value)}
                                    />
                                    <PaperInput
                                        fullWidth
                                        type="password"
                                        label="Password"
                                        icon="key"
                                        autocomplete="current-password"
                                        autofocus
                                        value={password()}
                                        onInput={(e) => setPassword(e.currentTarget.value)}
                                        error={asked().error}
                                    />
                                </PaperFlex>
                            )}
                        </Show>

                        <Show when={failure()}>
                            {(failed) => (
                                <PaperError
                                    title={`Couldn't set up ${name() || host()}`}
                                    error={failed()}
                                    action={{ label: "Try Again", onClick: startSetup }}
                                />
                            )}
                        </Show>

                        {/* the code is one click away whatever the setup is doing, failed included */}
                        <PaperFlex>
                            <PaperButton variant="text" size="small" onClick={() => {
                                stopSetup();
                                setCodeHint("");
                                goTo?.(CODE);
                            }}>
                                Connect with pairing code
                            </PaperButton>
                        </PaperFlex>
                    </PaperFlex>
                </PaperFlex>
            </PaperWizardStep>

            <PaperWizardStep index={CODE} canProceed={canProceedFromStep2()}>
                <PaperFlex center fullWidth fullHeight padding="full">
                    <PaperFlex
                        direction="column"
                        gap="full"
                        fullWidth
                        maxWidth="panel-small"
                    >
                        <PaperFlex direction="column" gap="half">
                            <PaperText preset="title">
                                Pairing Verification
                            </PaperText>
                            <PaperText preset="text">
                                Enter the 6-digit pairing code shown by
                                Paperboard on{" "}
                                {name() || host() || "the target computer"}.
                            </PaperText>
                            <Show when={codeHint()}>
                                <PaperText preset="hint">{codeHint()}</PaperText>
                            </Show>
                            <Show when={!codeHint() && probeUnreachable()}>
                                <PaperText preset="hint">
                                    Paperboard Server didn't answer at {host().trim()}:{port().trim() || DAEMON_PORT}.
                                    On that computer, run npx @mileniumhq/paperboard pair for the code,
                                    and npx @mileniumhq/paperboard install-service first if it isn't set up there.
                                </PaperText>
                            </Show>
                        </PaperFlex>
                        <SshProblem />

                        <PaperFlex direction="column" gap="half">
                            <PaperInput
                                fullWidth
                                label="Pairing code"
                                icon="lock"
                                autofocus
                                value={code()}
                                onInput={(e) => handleCodeInput(e.currentTarget)}
                                disabled={isPairing()}
                                error={pairError() || undefined}
                            />
                        </PaperFlex>
                    </PaperFlex>
                </PaperFlex>
            </PaperWizardStep>

            <Show when={closing()}>
                <PaperWizardStep index={PAIRING} canProceed={adds() !== null || pairing() !== null} hideBack>
                    <PaperFlex center fullWidth fullHeight padding="full">
                        <PaperFlex direction="column" gap="full" fullWidth maxWidth="panel-small">
                            <Show
                                when={adds()}
                                fallback={
                                    <>
                                        <PaperFlex direction="column" gap="half">
                                            <PaperText preset="title">Pairing Your Computers</PaperText>
                                            <Show when={pairing()}>
                                                <PaperText preset="text">
                                                    They all pair with each other, even if you close this.
                                                </PaperText>
                                            </Show>
                                        </PaperFlex>
                                        <Show
                                            when={pairing()}
                                            fallback={
                                                <PaperLoaderGroup>
                                                    <PaperLoader loaderStatus="indeterminate" label={`Adding ${name() || host()}...`} />
                                                </PaperLoaderGroup>
                                            }
                                        >
                                            {(first) => <PairingProgress first={first()} />}
                                        </Show>
                                    </>
                                }
                            >
                                {(asked) => (
                                    <>
                                        <PaperFlex direction="column" gap="half">
                                            <PaperText preset="title">Add {asked().names.length + 1} Computers?</PaperText>
                                            <PaperText preset="text">
                                                {name() || host()} is already paired with {asked().names.length === 1 ? "another" : "others"}. They all pair with your computers, and can use each other as you can.
                                            </PaperText>
                                        </PaperFlex>
                                        <PaperList selectable={false} standalone>
                                            <For each={[name() || host(), ...asked().names]}>
                                                {(other, index) => <PaperListItem value={String(index())} icon="desktop_windows">{other}</PaperListItem>}
                                            </For>
                                        </PaperList>
                                        <PaperFlex>
                                            <PaperButton variant="text" size="small" onClick={dontAdd}>Cancel</PaperButton>
                                        </PaperFlex>
                                    </>
                                )}
                            </Show>
                        </PaperFlex>
                    </PaperFlex>
                </PaperWizardStep>
            </Show>
        </PaperWizard>
    );
};

export default ComputerSetupWizard;
