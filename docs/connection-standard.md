# Countersign connection standard

Version 1

This is what a program must add to work with Countersign, a self-hosted registration portal. Countersign owns this standard, and every program builds to it. PACT is the first, and its exact values are near the end.

**The one rule above all others:** a program never locks anyone out of their information because of a key, a missing key, or an unreachable server.

## What to add

| Part | Needed? | What the program gains |
| --- | --- | --- |
| Paste and check a key | Required | Works everywhere, with no outside connection |
| Status page and reminder | Required | Shows who the copy is registered to |
| Register and update from inside the program | Optional | The key installs itself, and upgrades arrive without pasting |
| Term license rules | Only with a paid edition | Notice, grace period and read-only mode |

## Settled choices

These apply to every program.

- The form requires entity, contact name and email.
- Role, type of employer (public, private or non-profit) and use case are optional. Countersign keeps them in its own records and never puts them in the key.
- The daily check for an updated key is off until a site admin turns it on.
- Each program carries two public signing keys, one in use and one spare.

## Key format

A key is one line of text with three parts separated by periods:

```
<PREFIX>.<payload>.<signature>
```

- **Prefix:** the program’s short name in capitals plus the format number, such as `PACT1`.
- **Payload:** a JSON object in UTF-8, encoded as base64url without `=` padding.
- **Signature:** an Ed25519 signature, encoded the same way. It covers the text `<PREFIX>.<payload>` exactly as it appears in the key, including the period between them.

### Payload fields

| Field | Required | Meaning |
| --- | --- | --- |
| `v` | Yes | Format number. Always `1` for this version |
| `product` | Yes | The program the key is for, such as `pact` |
| `kid` | Yes | Which signing key was used, such as `k1` |
| `id` | Yes | Registration ID, such as `R-0001`. Never reused, even across programs |
| `entity` | Yes | The organization the copy is registered to |
| `contact` | Yes | The contact person’s name |
| `kind` | Yes | `registered`, `supporter` or `lifetime`. More kinds may be added |
| `issued` | Yes | Date first issued, as `YYYY-MM-DD`. Replacement keys keep the original date |
| `expires` | No | Last day of a term license, as `YYYY-MM-DD`. Free keys never have it |

Keys never contain an email address, a phone number, or anything else that shouldn’t be shown on a status page.

## Checking a key

The program does all of this by itself, with no connection. If any step fails, the key is not valid.

1. Remove all spaces and line breaks. Email programs often add them.
2. Refuse anything longer than 4,096 characters.
3. Split at the periods. There must be exactly three parts, and the first must be the program’s own prefix.
4. Decode the payload and read the JSON.
5. Check that `v` is `1` and `product` is this program.
6. Find the public key that matches `kid` in the program’s built-in list.
7. Check the signature against the first two parts of the key as received. Never rebuild the JSON first, because spacing or order could change.
8. Check that all required fields are present. Ignore fields that aren’t recognized.
9. If `expires` is present, compare it with today’s date on the program’s server. The key is good through the end of that day.

Only show the key’s details after step 7 passes. An unknown `kind` doesn’t make a key invalid, and the program shows it as written.

### Messages

| Situation | What to tell the admin |
| --- | --- |
| Damaged, incomplete or altered | This key isn’t valid. Copy the whole key and try again. |
| Made for another program | This key is for a different program. |
| Unknown `v` or `kid` | This version can’t read the key. Updating the program may help. |
| Valid | Registered to the entity, with the kind and issue date |

A key that isn’t valid never replaces one that is already installed.

## Signing keys

Each program has its own pairs of signing keys. The private half signs and stays with Countersign. The public half only checks signatures, so it is safe to build into the program, even one whose code is public.

### How a program knows which key to use

It never has to choose or switch. The program carries a list of public keys and accepts all of them, all the time. Each license names the one that signed it in `kid`, so the program looks up that name and checks against it.

For example, a program with `k1` and `k2` built in accepts licenses signed by either one from its first day. If Countersign starts signing with `k2`, nothing has to change in the program.

### Why two are enough

The spare covers the time between a problem and the program’s next release. That release adds a new spare, so there are always two ready.

| Stage | Public keys in the program | Countersign signs with |
| --- | --- | --- |
| Normal | `k1`, `k2` | `k1` |
| `k1` is lost or stolen | `k1`, `k2` (no update needed) | `k2` |
| Next release, if `k1` was only lost | `k1`, `k2`, `k3` | `k2` |
| Next release, if `k1` was stolen | `k2`, `k3` | `k2` |

A lost key stays on the list, so licenses it already signed keep working.

### If a private key is stolen

1. Countersign switches to the spare at once.
2. Countersign reissues every license the stolen key signed, with the same ID, kind and issue date, and emails the new ones.
3. A later release removes the stolen key from the list. From then on, forged licenses stop working in updated copies.
4. A site that hasn’t entered its new license by then sees the registration reminder again. For a free license, nothing else changes.

Copies that never update will keep accepting forged licenses. Offline checking makes that unavoidable.

### Rules for programs

- Store the public keys as a list, never as a single value.
- Never reuse a `kid` for a different key.
- Never ship a test key in a release.

## What the program shows

- **Where to enter a key:** a page only site admins can reach. It has a box for pasting a key and a link to the program’s registration page.
- **Registered copy:** “Registered to” and the entity, with the kind if it is `supporter` or `lifetime`.
- **Unregistered copy:** a small, friendly note for site admins, which they can dismiss. Other users never see it.

### What a key can never do

- A missing, damaged or rejected key never blocks sign-in or hides information. It never stops a feature either, unless an expired term license has already made the copy read-only.
- Registering a free copy never unlocks or removes anything.
- A free license never expires. If a paid edition comes later, licenses issued before it keep every feature they had.
- The program starts and runs normally when Countersign can’t be reached.

## Connecting online (optional)

A program can register and pick up new keys by itself. The program always makes the request, and Countersign never contacts the program. Pasting a key must still work, because some networks block outside connections.

All requests are HTTPS POSTs with JSON, sent from the program's server to `https://countersign.steadlinesystems.com`.

| Request | The program sends | Countersign answers |
| --- | --- | --- |
| `/api/v1/registrations` | The form, the product and a pickup code | `202`, and emails the confirmation link |
| `/api/v1/registrations/pickup` | The pickup code | `200` with `pending`, or `ready` and the key |
| `/api/v1/keys/latest` | The key it has now | `200` with `current`, or `updated` and the new key |

### Registering

```json
{"product":"pact","entity":"Example County","contact":"A. Sample",
 "email":"a.sample@example.gov","role":"","employer_type":"public",
 "use_case":"","pickup_code":"<32 random bytes, base64url>"}
```

`role`, `employer_type` and `use_case` can be empty or left out. `employer_type` is `public`, `private` or `nonprofit`. Set `news` to `true` only if the person asks for news about the program.

The other two requests send `{"pickup_code":"..."}` and `{"key":"..."}`. A successful answer looks like `{"status":"ready","key":"PACT1..."}`. An error has a message in `error`, and `fields` names any form fields that need fixing.

1. The page tells the admin what will be sent, and to which address, before they press the button.
2. The program creates the pickup code and stores it privately. It never shows or logs the code.
3. The registrant presses the button on the emailed page within 72 hours.
4. The program asks for the key every 10 seconds while the page is open, for up to 10 minutes. After that it asks once an hour until 72 hours have passed.
5. It checks the key like a pasted one, installs it, and deletes the pickup code.

The pickup code keeps working for 7 days after confirmation, in case the first answer is lost on the way.

### Getting an updated key

The program asks only when an admin presses **Check for an updated key**, or once a day if an admin has turned that on. It sends the installed key and nothing else: no usage, version or user information.

The program installs the new key only if all of these are true:

- It passes every check in this standard.
- The `product` and `id` match the installed key.
- It doesn't replace `lifetime` with another kind, or `supporter` with `registered`.
- It doesn't move an end date earlier, or add one. It may move one later. Programs with a paid edition have one exception, described next.

An admin can still paste in any valid key by hand. The program keeps the previous key, so a change can be undone.

#### When the new key adds an end date

This happens when someone with a free key buys a term license. A program needs this part only once it has a paid edition. Until then, it refuses the key as above.

If the end date is the only thing in the way:

- **When an admin pressed the button,** the program shows the new kind and end date, and says what happens after that date. It installs the key only if the admin agrees.
- **In the daily check,** the program never installs it. It may tell site admins that a new license is waiting.

If the admin says no, the installed key stays and nothing else changes.

### When something goes wrong

| Answer | What the program does |
| --- | --- |
| No answer within 10 seconds | Says Countersign can't be reached, and offers the website and pasting instead |
| `400` | Shows which form field needs fixing |
| `404` | Says the registration or key wasn't found. Keeps the installed key. A voided license also gets this answer |
| `429` | Waits as long as the `Retry-After` header says |
| `500` or higher | Treats it like no answer |

None of these ever remove a key or interrupt the program.

## Term licenses

These rules only apply to a key with an `expires` date. Until a program has a paid edition, it only needs to recognize the date and show a notice once it has passed.

| Phase | When | What happens |
| --- | --- | --- |
| Active | Until 30 days before `expires` | Everything works |
| Renewal notice | The 30 days up to and including `expires` | Everything works, and site admins see a notice |
| Grace | The next 90 days | Everything works, and the notice says when editing will stop |
| Read-only | After that | Creating and editing stop until a valid key is entered |

In read-only mode, these always work: viewing, searching, printing, exporting, backups, restores, signing in, removing a person’s access, and entering a new key.

The program remembers that a term key was used, so removing an expired key doesn’t bring editing back. Entering a valid key restores editing at once, with no connection needed.

## Example: PACT

| Setting | Value for PACT |
| --- | --- |
| `product` | `pact` |
| Prefix | `PACT1` |
| Registration page | `countersign.steadlinesystems.com/pact` |
| Public keys | `k1` and `k2`, supplied when Countersign goes live |
| Where the key is entered | Admin → Site → Status, or first-run setup |
| Reminder | Site admins’ dashboard, dismissed for 90 days at a time |
| Parts to build now | Paste and check, status page and reminder, online registration and updates |
| Parts to build later | Read-only mode, with the first paid edition |

### Changes to PACT’s roadmap

These update item [RM-49.8](https://github.com/tleafnexus/pact/blob/main/README.md), which was written before Countersign owned the standard.

| RM-49.8 says today | Change it to |
| --- | --- |
| PACT defines the key format in `docs/registration-key-format.md` | Countersign defines it in this standard. PACT links here and doesn’t keep its own copy |
| The signature covers “exactly those payload bytes” | The signature covers the text `PACT1.<payload>` as it appears in the key |
| PACT “never contacts any server” | PACT contacts only Countersign, and only when a site admin registers, checks for an updated key, or turns on the daily check |
| Registering “never unlocks or removes anything” | Still true for free licenses. An expired term license follows the term license rules |
| What happens after `expires` is undecided | 90 days of grace, then read-only, built with the first paid edition |
| PACT holds a list of public keys by `kid` | No change. The list starts with two |

**Still open for PACT:** whether staff can acknowledge policies in read-only mode. The recommendation is yes.

## Testing a program

This sample key was signed with a throwaway test key named `t1`. A program that follows the steps above accepts it when `t1` is in its list, and rejects it otherwise.

Public key `t1` (32 bytes, base64url):

```
weew4ZlAC7NDorfN-HqTNn5utlUtEar4Qg1W5PPAzcU
```

Sample key, on one line:

```
PACT1.eyJ2IjoxLCJwcm9kdWN0IjoicGFjdCIsImtpZCI6InQxIiwiaWQiOiJSLTAwMDEiLCJlbnRpdHkiOiJFeGFtcGxlIENvdW50eSIsImNvbnRhY3QiOiJBLiBTYW1wbGUiLCJraW5kIjoicmVnaXN0ZXJlZCIsImlzc3VlZCI6IjIwMjctMDItMDEifQ.F9WbfqFvfuB39lQ1Vihr2uaI-fcGhoj-u4Xb1HWYtg4htCB_szhjwF2QeKFICN96A8cTTg80I8E5w-e4SBnRAw
```

The full set is in [test/sample-keys.json](../test/sample-keys.json), with the expected result for each key. Copy that file into the program’s own tests:

| Sample | Expected result |
| --- | --- |
| One of each kind, including a name with accented letters | Accepted |
| Extra spaces and line breaks | Accepted |
| An extra field, or an unknown `kind` | Accepted |
| Signed with the spare key | Accepted |
| An `expires` date in the past | Recognized, and shown as expired |
| One character changed | Rejected |
| Unknown `v`, unknown `kid`, or another product | Rejected |

## Adding another program

1. Choose its `product` name and prefix. Neither can change after the first key is issued.
2. Create the program in Countersign, which makes its registration page and both signing key pairs.
3. Build the required parts into the program, with its two public keys.
4. Run the sample keys through the program’s tests.
5. Register one copy from start to finish before release.

## Changing this standard

- New optional fields and new kinds can be added at any time, because programs ignore or display what they don’t know.
- Any other change to the key gets a new format number in both `v` and the prefix, such as `PACT2`. Countersign keeps issuing the old format to programs that need it.
- Changes to the online requests get a new address, such as `/api/v2/`, and the old one keeps working.
- This file is the official copy. If another copy differs, this one is right.
