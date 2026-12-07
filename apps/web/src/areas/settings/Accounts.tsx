import { useState } from "react";
import { toast } from "sonner";
import { rpc } from "@/data/core";
import { useProjectId } from "@/data/project";
import { useRpc } from "@/data/queries";
import { Badge, Button, Card, confirmDelete, Field, Input } from "@/kit";
import { ExternalLink, KeyRound, LogOut, Smartphone } from "@/kit/icons";
import { Group, SettingRow } from "./common";

const EMBEDDED_SETUP = "https://accounts.google.com/EmbeddedSetup";

/**
 * Store accounts for Fetch (doc 21): what getting a game's app falls back to when the free ways
 * can't. Kept in the OS keychain, set only here; agents never see them.
 */
export function Accounts() {
  const state = useRpc("accounts.state", {});
  const remove = async (kind: "google" | "apple") => {
    const yes = await confirmDelete({
      title: kind === "google" ? "Remove the Google account?" : "Sign out of the Apple ID?",
      description: "You'll be asked for it again the next time it's needed.",
      action: kind === "google" ? "Remove" : "Sign out",
    });
    if (!yes) return;
    try {
      await rpc("accounts.remove", { kind });
      await state.refetch();
      toast.success(kind === "google" ? "Google account removed" : "Apple ID signed out");
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  return (
    <Group
      title="Accounts"
      description="Getting a game's app tries the free ways first (a mirror, anonymous Google Play). These are the fallback, asked for once and kept in your OS keychain. Agents never see them."
    >
      <Card className="grid divide-y divide-line">
        <SettingRow
          title={
            <span className="flex items-center gap-2">
              <KeyRound className="size-3.5 text-faint" />
              Google account
              {state.data?.google ? <Badge tone="ok">set</Badge> : <Badge>not set</Badge>}
            </span>
          }
          hint={
            state.data?.google
              ? `${state.data.google} · Android apps the anonymous accounts can't reach, in your region`
              : "Use a separate Google account: Google can flag automated downloads."
          }
        >
          {state.data?.google ? (
            <Button size="sm" variant="ghost" icon={LogOut} onClick={() => void remove("google")}>
              Remove
            </Button>
          ) : null}
        </SettingRow>
        {state.data && !state.data.google ? (
          <GoogleSignIn onDone={() => void state.refetch()} />
        ) : null}
        <SettingRow
          title={
            <span className="flex items-center gap-2">
              <Smartphone className="size-3.5 text-faint" />
              Apple ID
              {state.data?.apple ? <Badge tone="ok">signed in</Badge> : <Badge>not set</Badge>}
            </span>
          }
          hint={
            state.data?.apple
              ? `${state.data.apple} · free iOS apps (their art, data and text; the code stays encrypted)`
              : "Free iOS apps. Apple sends a code to your devices the first time."
          }
        >
          {state.data?.apple ? (
            <Button size="sm" variant="ghost" icon={LogOut} onClick={() => void remove("apple")}>
              Sign out
            </Button>
          ) : null}
        </SettingRow>
        {state.data && !state.data.apple ? (
          <AppleSignIn ipatool={state.data.ipatool} onDone={() => void state.refetch()} />
        ) : null}
      </Card>
    </Group>
  );
}

/**
 * Desktop: Google's page opens in its own window and the token is read from it. In a browser the
 * user copies EmbeddedSetup's `oauth_token` cookie by hand.
 */
function GoogleSignIn({ onDone }: { onDone: () => void }) {
  const bridge = window.mosim;
  const [email, setEmail] = useState("");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const save = async (address: string, oauthToken: string) => {
    setBusy(true);
    try {
      await rpc("accounts.google", { email: address.trim(), oauthToken: oauthToken.trim() });
      setToken("");
      onDone();
      toast.success("Google account saved");
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const openWindow = async () => {
    if (!bridge) return;
    const got = await bridge.googleSignIn();
    if (!got) return;
    // The page didn't show the email: the user types it, the token waits in the field.
    if (!got.email) {
      setToken(got.oauthToken);
      toast.info("Signed in. Type the account's email to finish.");
      return;
    }
    await save(got.email, got.oauthToken);
  };
  return (
    <div className="grid gap-3 px-4 py-3">
      {bridge && !token ? (
        <div className="flex items-center gap-3">
          <Button variant="primary" loading={busy} onClick={() => void openWindow()}>
            Sign in with Google
          </Button>
          <span className="text-sm text-faint">
            Opens Google's page in a window of its own; sign in and press I agree.
          </span>
        </div>
      ) : null}
      {!bridge || token ? (
        <>
          {!bridge ? (
            <p className="text-sm text-muted">
              Open{" "}
              <a
                className="inline-flex items-center gap-1 text-accent underline-offset-2 hover:underline"
                href={EMBEDDED_SETUP}
                target="_blank"
                rel="noreferrer"
              >
                Google's sign-in page <ExternalLink className="size-3" />
              </a>
              , sign in and press I agree, then copy the <code>oauth_token</code> cookie (developer
              tools › Application › Cookies). It works once, for a few minutes.
            </p>
          ) : null}
          <div className="flex items-end gap-2">
            <Field label="Email" className="flex-1">
              <Input
                value={email}
                placeholder="downloads@gmail.com"
                onChange={(e) => setEmail(e.target.value)}
              />
            </Field>
            {!bridge ? (
              <Field label="oauth_token" className="flex-[2]">
                <Input
                  mono
                  type="password"
                  value={token}
                  placeholder="oauth2_4/…"
                  onChange={(e) => setToken(e.target.value)}
                />
              </Field>
            ) : null}
            <Button
              variant="primary"
              loading={busy}
              disabled={!email.includes("@") || !token.trim()}
              onClick={() => void save(email, token)}
            >
              Save
            </Button>
          </div>
        </>
      ) : null}
    </div>
  );
}

/** Email and password, then the code Apple sends to the user's devices (ipatool keeps the session). */
function AppleSignIn({ ipatool, onDone }: { ipatool: boolean; onDone: () => void }) {
  const project = useProjectId();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [asked, setAsked] = useState(false);
  const [busy, setBusy] = useState(false);
  const install = async () => {
    if (!project) return;
    try {
      await rpc("intake.install", { project, tool: "ipatool" });
      toast.info("Installing ipatool; this takes a minute.");
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  if (!ipatool) {
    return (
      <div className="flex items-center gap-3 px-4 py-3 text-sm text-muted">
        Signing in to the App Store needs ipatool (about 30 MB).
        {project ? (
          <Button size="sm" onClick={() => void install()}>
            Install ipatool
          </Button>
        ) : (
          <span className="text-faint">Open a project to install it.</span>
        )}
      </div>
    );
  }
  const signIn = async () => {
    setBusy(true);
    try {
      const result = await rpc("accounts.apple", {
        email: email.trim(),
        password,
        ...(asked && code.trim() ? { code: code.trim() } : {}),
      });
      if (result.codeNeeded) {
        setAsked(true);
        toast.info("Enter the code Apple just sent to your devices.");
        return;
      }
      setPassword("");
      setCode("");
      setAsked(false);
      onDone();
      toast.success("Signed in to the App Store");
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="grid gap-2 px-4 py-3">
      <div className="flex items-end gap-2">
        <Field label="Apple ID" className="flex-1">
          <Input
            value={email}
            placeholder="you@icloud.com"
            onChange={(e) => setEmail(e.target.value)}
          />
        </Field>
        <Field label="Password" className="flex-1">
          <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} />
        </Field>
        {asked ? (
          <Field label="Code" className="w-28">
            <Input
              mono
              value={code}
              placeholder="123456"
              onChange={(e) => setCode(e.target.value)}
            />
          </Field>
        ) : null}
        <Button
          variant="primary"
          loading={busy}
          disabled={!email.trim() || !password || (asked && !code.trim())}
          onClick={() => void signIn()}
        >
          Sign in
        </Button>
      </div>
      <p className="text-xs text-faint">
        The first sign-in prepares Apple's signing code and can take a few minutes. Mosim keeps only
        the Apple ID; ipatool keeps the session in your keychain.
      </p>
    </div>
  );
}
