/**
 * The pages before the workspace: sign-in, as BB's pairing card; setup (the owner's account),
 * as BB's first-run page.
 */
import { Button } from "@astryxdesign/core/Button";
import { TextInput } from "@astryxdesign/core/TextInput";
import { Icons } from "./icons.tsx";

export function SignInPage() {
  return (
    <main className="bbl-card-page">
      <div className="bbl-signin">
        <div className="bbl-signin-head">
          <h1 className="bbl-signin-title">Sign in to Ada&apos;s workspace</h1>
          <p className="bbl-signin-text">
            With your email and password, or with GitHub.
          </p>
        </div>
        <form className="bbl-form" onSubmit={(event) => event.preventDefault()}>
          <TextInput
            label="Email"
            type="email"
            placeholder="you@example.com"
            value=""
            onChange={() => {}}
          />
          <TextInput
            label="Password"
            type="password"
            value=""
            onChange={() => {}}
          />
          <Button
            label="Sign in"
            variant="primary"
            width="100%"
            type="submit"
          />
        </form>
        <div className="bbl-or">or</div>
        <Button
          label="Continue with GitHub"
          icon={<Icons.github />}
          width="100%"
        />
      </div>
    </main>
  );
}

export function SetupPage() {
  return (
    <div className="bbl-setup">
      <div className="bbl-setup-top">
        <span className="bbl-wordmark">bb box</span>
      </div>
      <main className="bbl-setup-body">
        <div className="bbl-setup-head">
          <h1>Set up this workspace</h1>
          <p>Make the owner&apos;s account. You can invite the others next.</p>
        </div>
        <form
          className="bbl-setup-form"
          onSubmit={(event) => event.preventDefault()}
        >
          <TextInput label="Name" value="Ada Lovelace" onChange={() => {}} />
          <TextInput
            label="Email"
            type="email"
            value="ada@example.com"
            onChange={() => {}}
          />
          <TextInput
            label="Password"
            type="password"
            description="At least 8 characters."
            value=""
            onChange={() => {}}
          />
        </form>
        <div className="bbl-setup-actions">
          <Button label="Create account" variant="primary" icon={undefined} />
        </div>
      </main>
    </div>
  );
}
