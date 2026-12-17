import {
    PaperCode,
    PaperFlex,
    PaperText,
    PaperTextList,
} from "@mileniumhq/paperui";

export default function CloudDoc() {
    return (
        <PaperFlex direction="column" gap="double" fullWidth>
            <PaperText preset="header" as="h1">Paperboard Cloud</PaperText>
            <PaperText preset="body" as="p">
                Paperboard Cloud lets you reach your computers and their panels from anywhere, share websites, and let AI apps use your panels.
                Your computers and files stay on your computers.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="sign-in">Sign in</PaperText>
            <PaperText preset="body" as="p">
                Choose <PaperCode>Account</PaperCode> beside Settings at the bottom of Paperboard, then <PaperCode>Sign in</PaperCode>.
                Your browser opens app.paperboard.dev and Paperboard shows a code. Approve only if the browser shows the same code. Keep the sign-in link private. Closing the sign-in window cancels the request.
            </PaperText>
            <PaperText preset="body" as="p">
                There is no password. You sign in with a passkey: your phone, your computer's fingerprint or face sign-in, or a security key.
                A new account starts with your email, a code sent to it, and a passkey.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="link">Linking computers</PaperText>
            <PaperText preset="body" as="p">
                Signing in links the computer you sign in on, with the same passkey, and every computer paired with it links too. Paired computers are always linked together: a computer you pair later links as it joins, and one you remove from your computers is unlinked.
                Your computers trust only the passkeys they were linked with. To give another passkey access, sign out of the desktop app and sign back in with that passkey.
            </PaperText>
            <PaperText preset="body" as="p">
                In the desktop app, unlinking from <PaperCode>Account</PaperCode> › <PaperCode>Computers</PaperCode> unlinks a computer and every computer paired with it. Nothing on them is removed.
            </PaperText>
            <PaperText preset="body" as="p">
                Add, rename and remove computers in the desktop app. Paperboard on the web shows them, but can't change them.
            </PaperText>
            <PaperText preset="body" as="p">
                Paired computers linked to the same account exchange encryption keys when they reach each other on your network.
                They can then share encrypted changes through Cloud even when they're on different networks.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="plans">Plans</PaperText>
            <PaperTextList>
                <li><PaperCode>Starter</PaperCode>, $2.99 a month: reach your computers from anywhere, share 3 websites, let AI apps use your panels, 3 custom domains.</li>
                <li><PaperCode>Plus</PaperCode>, $6.99 a month: open any port, like game servers, 100 GB of backup storage, 5 custom domains.</li>
                <li><PaperCode>Pro</PaperCode>, $11.99 a month: 500 GB of backup storage, more bandwidth, 10 custom domains.</li>
            </PaperTextList>
            <PaperText preset="body" as="p">
                Cancel from <PaperCode>Account</PaperCode> › <PaperCode>Subscription</PaperCode>. Your plan stays until the end of the period you paid for, and you can resume until then.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="account">Your account</PaperText>
            <PaperText preset="body" as="p">The Account menu has everything about your account:</PaperText>
            <PaperTextList>
                <li><PaperCode>Account</PaperCode>: your email, signing out, and deleting the account.</li>
                <li><PaperCode>Subscription</PaperCode> and <PaperCode>Billing</PaperCode>: your plan, your card, and every charge with its receipt.</li>
                <li><PaperCode>Computers</PaperCode>: the computers linked to your account, and, in the desktop app, unlinking them. <PaperCode>Ask for passkey again</PaperCode> makes every browser that opened your computers, this one too, use your passkey to open them again.</li>
                <li><PaperCode>Devices</PaperCode>: everywhere you're signed in. Rename one, sign it out, or sign out all others.</li>
                <li><PaperCode>Passkeys</PaperCode>: add, rename and remove them. Your last passkey can't be removed.</li>
                <li><PaperCode>Connected apps</PaperCode>: the AI apps you let use your Paperboard. Choose a computer and an expiry when you approve an app. Revoke access from the desktop app on any paired computer.</li>
            </PaperTextList>
            <PaperText preset="body" as="p">
                Changing your email, deleting your account, adding or removing passkeys, and asking every browser for your passkey again ask for a passkey, so in the desktop app they open in your browser.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="lost-passkey">Lost your passkeys</PaperText>
            <PaperText preset="body" as="p">
                On app.paperboard.dev, choose to recover your account and enter your email. With the code it sends you, you can manage your subscription and billing, and add a new passkey.
                We email you when a passkey is added this way.
            </PaperText>
            <PaperText preset="body" as="p">
                Sign in with the new passkey. Your computers don't trust it yet: on one of them, sign out of the desktop app and sign back in with the new passkey.
                That links the passkey on that computer and every computer paired with it. Your old passkeys stay on your account until you remove them in Account → Passkeys.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="delete">Delete your account</PaperText>
            <PaperText preset="body" as="p">
                Deleting your account cancels your subscription right away and signs out every device.
                Your computers, panels and files stay on your computers.
            </PaperText>
        </PaperFlex>
    );
}
