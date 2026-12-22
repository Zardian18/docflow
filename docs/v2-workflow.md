# DocFlow v2 — order workflow (for review before building)

How an export order moves through DocFlow v2, from the buyer's first requirements to the shipment being delivered. This is the proposed flow from `docs/v2-gap-analysis.md`, with the owner's answers of 20 Oct 2026 applied, including the Phase 3 change: shipment tracking starts at sailing, and shipping documents are prepared only when the buyer asks (updated by D42 for new orders).

**Key:**

| Tag | Meaning |
|---|---|
| **[Team]** | Anyone in that team can do it (Regulation, Materials, Design, Production, Accounts, Logistics) |
| **[Named]** | A specific person, from the buyer's default chain, changeable per order by Marketing (Creator, Marketing, Approver) |
| **[Loop]** | A back-and-forth where every round is recorded |
| **[Auto]** | The app does it |

The diagrams render on GitHub. In VS Code, use Markdown preview with a Mermaid extension (e.g. "Markdown Preview Mermaid Support").

---

## Phase 1 · Sales and Proforma Invoice

Ends when Accounts confirms the advance payment arrived. That starts production.

```mermaid
flowchart TB
  A["Marketing creates the order<br/>buyer · its chain"] --> B{{"CBM loop<br/>Creator ⇄ Marketing"}}
  B -->|Marketing confirms| C["Buyer confirmed the CBM<br/>⏱ Tracker B starts"]
  C --> D["Creator uploads the PI with rates"]
  D --> E["Marketing approves"]
  E --> F["Approver 1 approves"]
  F --> G["Approver 2 approves<br/>ALL or ANY, per order"]
  E -.->|rejects with reason| D
  F -.->|rejects with reason| D
  G -.->|rejects with reason| D
  G --> NR["Creator uploads the PI without rates<br/>(no approval needed)"]
  NR --> H["Marketing logs: PI sent,<br/>advance payment requested"]
  H --> I["Accounts verifies the advance<br/>date · amount · reference · proof<br/>⏱ Tracker A starts"]
```

1. **[Named] Marketing** creates the order in the app: the buyer (from the Buyer list; the buyer is the company), whose default chain fills in the Creator and approvers. Marketing can change the people and ALL/ANY for this order (D27). Talking to the buyer before this happens outside the app.
2. **[Named] Creator ⇄ Marketing [Loop: CBM].** The Creator uploads the CBM (a file). Marketing confirms it or sends it back with a required comment, as many rounds as needed.
3. **[Named] Marketing** presses **"Buyer confirmed CBM"**, with the date. This starts **Tracker B**, and the PI task opens for the Creator automatically. Only now does **Final CBM** appear in **Details → Documents you can open** for everyone who can currently see the order. A team joining later gets the same accepted file, not the revision thread or earlier drafts (D39).
4. **[Named] Creator** uploads the **PI with rates** and lists the order's products. The app prompts them to change the order number (ORD-0007 at first) to the PI number (D27). The version without rates comes later (step 6, D32).
5. **[Named] Marketing → Approver 1 → Approver 2** approve the PI with rates in that order. Each approval uses ALL or ANY, as set for the order. Any of them can reject with a reason: the PI goes back to the Creator, and after the fix the approvals start again from Marketing.
6. **[Named] Creator**, once the PI is approved, uploads the **PI without rates, buyer name or address**. No approval is needed (D32).
7. **[Named] Marketing** logs that the PI was sent and the advance payment was requested.
8. **[Team] Accounts** verifies the advance arrived (date, amount, reference, optional proof). **Phase 2 starts**, along with **Tracker A**.

---

## Phase 2 · Production

**Marketing updates (communication only).** During active Phase 2, the order’s named Marketing person can use **Add update** in Chain. A comment is required; one PDF is optional. Public updates and their PDFs are visible to everyone who can open the order. **Make this private** uses the existing audience picker, inbox notices and oversight rules. The writer can revisit the post in Chain or History; unrelated Phase 2 work remains hidden from Marketing alone. Posting does not open a task, transfer work or cast a vote.

Three tracks start at once for each product. They meet when every material has been delivered, then Production checks quality and hands over to Logistics.

```mermaid
flowchart TB
  S(["Advance verified · production starts"]) --> RM["Materials · raw material<br/>order raw material for each product"]
  S --> AX{{"Annexure loop · per product<br/>Materials (packaging) ⇄ Regulation"}}
  S --> AW{{"Artwork loop · per product<br/>Design ⇄ Regulation"}}
  AX -->|Regulation confirms| PK["Materials · packaging<br/>order packaging and start printing<br/>(opens only when BOTH are confirmed)"]
  AW -->|Regulation confirms| PK
  RM --> T[("Component table per product<br/>Materials fills in dates as things arrive")]
  PK --> T
  T -->|every component of every product delivered| QA{{"Production QA<br/>Production ⇄ Materials or Design"}}
  QA -->|Whole order accepted| HO["Production weighs and records each product/batch"]
  HO -->|Complete handover shared| P3["Phase 3: Logistics sizes the container"]
```

1. **[Team] Materials, tag "raw material":** one task per product, to order the raw materials (API). Nothing holds this up.
2. **[Team] Materials ⇄ Regulation [Loop: annexure], tag "packaging":** for each product, Materials drafts the packaging annexure and Regulation confirms it or returns it with comments.
3. **[Team] Design ⇄ Regulation [Loop: artwork]:** for each product, Design sends the artwork and Regulation confirms it or returns it. This runs independently of the annexure; either can be confirmed first.
4. **[Team] Materials, tag "packaging":** the **"Order packaging and print"** task appears only once that product's annexure **and** artwork are both confirmed.
5. **[Team] Materials** maintains each product's component table. **Record dispatch** and **Record delivery** stamp the respective missing dates when saved (D43); a component counts as delivered once its **Deliver Date** is recorded.
6. **[Auto]** When every component of every product is delivered, Production QA opens.
7. **[Team] Production ⇄ Materials or Design [Loop: QA].** Production checks the materials and can send problems back with notes. QA resumes once the fix comes back. From template v5, opening QA freezes the original Materials table and its displayed days. Production returns or accepts the **whole order**; there are no row verdicts. Each return opens a numbered working copy of every product and component, including unchanged rows. Only the receiving team edits it until resubmission. A further return preserves that submission and starts from its corrections. Materials shows rejection, resubmission and Production decision dates, India-calendar fixing days (return to resubmission), and elapsed days from each return until final order acceptance. The first round’s elapsed time covers the whole rework period. Private QA reasons and edit notes keep their audience in Materials and History; POs keep their existing document controls. Older orders keep their pinned workflow.
8. **[Team] Production — batch handover (v6).** QA acceptance opens a separate task; container sizing does not start yet. For each order product, record one or more actual batches: batch number, manufacturer, actual expiry, packed weight in kg measured by Production, quantity and unit, and a certificate of analysis with accompanying text. Each certificate belongs to its own batch. Only a complete handover opens Phase 3. The order’s named Marketing person and Logistics can **View production details** in My Work, even after delivery. This does not reveal other Phase 2 work. Production, Admin and Approver roles retain document access. Orders pinned to v5 or earlier do not acquire this task.

**Who sees which PI** (the server enforces this):

| PI version | Who sees it |
|---|---|
| Without rates | Regulation, Materials, Design |
| Full | Logistics, Accounts, Production |
| Both | Marketing, the approvers, Admin |

---

## Phase 3 · Logistics and shipment

After the remaining payment is approved, the shipment sails and Logistics tracks it. For new orders (template v7 and later), Logistics prepares named draft shipping documents when the buyer asks. The order shows **No Action Needed** once Logistics has sent the approved documents to the buyer, and **Done** once Logistics confirms the buyer received the goods.

```mermaid
flowchart TB
  H(["Hand-over from Production"]) --> C1{{"Container sizing loop<br/>Logistics ⇄ Marketing"}}
  C1 -->|Marketing confirms| C2{{"Invoice packaging loop<br/>Logistics ⇄ Marketing<br/>Logistics uploads the real invoice"}}
  C2 -->|Marketing confirms| RP["Marketing logs: remaining payment requested"]
  RP --> P1["Accounts verifies payment"] --> P2["Marketing"] --> P3["Approver 1"] --> P4["Approver 2 · ALL or ANY"]
  P2 -.->|reject| P1
  P3 -.->|reject| P1
  P4 -.->|reject| P1
  P4 --> SAIL["Logistics logs: shipment sailed"]
  SAIL --> CP["Logistics posts shipment updates<br/>route · delays · at port · customs …<br/>as many as needed, until delivered"]
  SAIL --> ASK["Buyer requests draft shipping documents"]
  ASK --> DRAFT["Logistics names and uploads each document"]
  DRAFT --> M["Order’s named Marketing reviews the set"]
  M -.->|reject with reason| DRAFT
  M -->|approve| SENT["Logistics sends approved documents to the buyer<br/>status: No Action Needed"]
  SENT --> DONE(["Logistics confirms the buyer received the goods<br/>status: Done"])
  CP --> DONE
```

1. **[Team] Logistics ⇄ [Named] Marketing [Loop: container sizing]:** container and sizing details, until Marketing confirms.
2. **[Team] Logistics ⇄ [Named] Marketing [Loop: invoice packaging]:** Logistics prepares and uploads the real invoice, as a separate loop, until Marketing confirms.
3. **[Named] Marketing** logs that the remaining payment was requested. This only records the request: Marketing can't confirm that the buyer paid.
4. **Payment check: [Team] Accounts → [Named] Marketing → Approver 1 → Approver 2.** Accounts confirms the money arrived, then the three sign off in turn. A rejection goes back to Accounts with the reason, and Marketing chases the buyer.
5. **[Team] Logistics** logs that the **shipment sailed**. Tracking starts here.
6. **[Team] Logistics** posts shipment updates for as long as the goods are in transit: route, delays, at port, customs, and so on. Each has a status from a list, free text and the recorded India date, and there can be any number of them. Updates can be posted at any time until delivery, including while the drafts are being prepared.
7. **[Team] Logistics** logs the buyer’s request, gives each draft a name, attaches its file and submits the complete set.
8. **[Named] Marketing** approves the set or returns it with a reason. Logistics must submit a fresh, nonempty set on each revision. Earlier submissions remain in History and Documents under their original privacy rules.
9. **[Team] Logistics** sends the approved documents to the buyer and marks them sent. The status becomes **No Action Needed**.
10. **[Team] Logistics** confirms the buyer received the goods. The status becomes **Done**. Only Logistics can close the order, and only after the documents have been sent.

---

## What everyone sees

**Workflow action dates (D43).** Action cards show today’s India date without a date picker. The server records the India date when the action is taken, including payment verification, the buyer’s draft request, and all shipping milestones or updates. History keeps the actual UTC audit instants and existing dates. The PO date, batch expiry and date filters remain editable inputs.

### The three clocks, always shown with their dates

| Tracker | Counts from | Example |
|---|---|---|
| **B** · since the chain started | "Buyer confirmed CBM" | 34 days · since 18 Sep 2026 |
| **A** · since production started | Accounts verifying the advance | 21 days · since 1 Oct 2026 |
| **C** · how long this team has held the task | Only the time the task sat with that team, rounded up to whole days | Materials · annexure for Prod A · 2 days |

In the owner's Tracker C example (Materials day 1, Regulation 3 days, Materials the next day), Materials shows **2 days**. The time with Regulation isn't counted.

### Component table, one per product (example: Prod A, invented rows)

| Sr. | Prod Name | Type | PO Qty | Order Qty | PO Date | Days since PO | Dispatch | Deliver | LR Details | Challan No. | Trident Remark | TNS Remark |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | Carton 10×20 | Packaging | 5,000 | 5,100 | 02 Oct | 20 | 14 Oct | 17 Oct ✓ | LR-88231 | CH-4410 | — | 2% extra run |
| 2 | Label, front | Packaging | 5,000 | 4,950 | 02 Oct | 20 | — | waiting | — | — | Reprint asked | — |
| 3 | Paracetamol API | Raw material | 250 kg | 250 kg | 03 Oct | 19 | 10 Oct | 12 Oct ✓ | LR-87110 | CH-4388 | — | — |

- **PO Quantity:** what the buyer ordered on their purchase order. **PO Date:** when they placed it.
- **Order Quantity:** what was actually manufactured, often about 2% more or less.
- **The remarks:** TNS is the manufacturer and Trident the exporter.
- **Editing:** Materials edits details, including both remarks and the actual buyer PO date, from their dashboard. Dispatch and delivery dates are read-only once recorded, including in revisions. Every change is logged with who and when.

### Dashboards and the live chain view
- **One dashboard per person,** with a tab per team or role and an "All my work" tab. The task waiting longest is at the top.
- **Filters:** buyer, dates and stage. Materials can also filter by raw material or packaging (both are shown by default).
- **Live chain view:** any order opens to its whole chain, showing every step and every loop round with who, when and their comment, with today's position highlighted.
- **No emails.** People sign in daily and work from their dashboard.

---

## Please check before building

1. **Order of Phase 1:** is it right that the CBM is confirmed before the PI is drafted, and that the advance comes after PI approval?
2. **Per product:** annexure, artwork, raw-material ordering and packaging ordering each happen once per product, not once per order.
3. **Production waits for everything:** it starts only when every component of every product is delivered, not product by product.
4. **Phase 3 order:** container sizing, then the invoice, then the payment request and payment check, then the shipment sails and is tracked. When the buyer asks, Logistics prepares the named drafts, Marketing approves the set, Logistics sends it, and then delivery.
5. **Rejections:** a PI rejection goes back to the Creator, a payment rejection goes back to Accounts, and a draft-set rejection goes back to Logistics to correct it.

### Incoming handoff comments (D38)
On the Chain tab, **Waiting for you** shows the incoming comment above the relevant task. No comment appears if the transition had none or the person cannot read the original History event. When an ALL stage has several voters, those still to vote keep seeing the original handoff, not another voter’s remarks. The next stage gets the vote that actually advanced the workflow. Tasks already held before migration 0020 have no recorded source event: their existing History stays available, and the top copy begins with the next handoff. No pinned template is changed.

### Notification sound (D40)
Select **Sound off** to enable a short chime for new assignments and private shares. The preference starts off and stays with this account in this browser profile. Clearing site data resets it. After reloading or opening another tab, click or press a key in the app to allow browser audio. Muting, unmuting and signing in do not play a preview or replay old work.

The open app checks its authenticated My Work data on the existing 60-second foreground cadence and on refocus. Several arrivals in one response make one sound. Dashboard display filters do not change which work belongs to you. A task returned to you has a new assignment and can sound again. The sound contains no names or message content. Tabs of the same profile coordinate; independent devices can each sound. Background or sleeping tabs can be delayed, and work completed entirely between checks may never be announced. Closed apps, blocked audio/storage, unsupported browsers and muted devices do not provide reliable audible alerts. The dashboard remains authoritative.

### Overdue work (D41)
Open **My Work → Notifications** to see assignments waiting for your action for more than five full days. At exactly five days there is no reminder; it appears on the next dashboard refresh after that point. The order number opens the Chain at the pending task. This clears only your reminder, even if you later sign in on another device. The task stays in All my work until it moves on. Returning a task starts a new wait; earlier waits do not count. Shared with you and notification sound are unchanged.


### Optional Approver cover (D36)

- **My Work → Optional cover** lists open operational tasks another person or team holds. If the Approver is actually assigned (named or on the holding team), that task stays in their regular work instead. Cover is not reassignment and does not generate arrival chimes or overdue reminders.
- The same task advances and the original holder's pending entry clears when it hands over. The next holder sees the incoming comment only if they could already see its source. History records the real employee and the team or named slot they covered. Uploads must belong to that employee. Task forms for a previous holder, side, or run are rejected rather than applied to the current assignment.
- Cover includes Materials edits and PO uploads in the existing editable window, and edits to the working QA revision while the routed team holds it. It does not reopen originals or submitted revisions, change document/private-message visibility, or authorize standalone order edits, chain edits, admin changes or Phase 2 Marketing posts.
- Production QA confirmation/return is operational. Approval-chain votes are not: assigned people vote for themselves at their stage, including Marketing's draft set review, with existing pooled stages unchanged. An Approver can cover an earlier operational task and still cast their own later vote.
- New orders pin **v8**. **Approver 1** must pass before **Approver 2** opens. Both stages use the same Approver employee role and each keeps its own AND/OR gate. Previously pinned versions keep their stage names, people and votes; employees previously holding the Head Approver role now have the Approver role and can still finish those assignments. The shipping draft review in v7 and v8 remains assigned Marketing only.

### Optional new-product artwork (v9, D44)
During CBM preparation, the Creator may enter a product name and brief for each new product needing artwork. Each request appears in Design’s My Work independently. Design may ask for clarification (Creator replies to Design), then submits one or more named files of any type (D50) as a single version. Regulation reviews the set; a return needs a reason and goes to Design. Regulation approval hands it to the Creator, who accepts it or returns it to Design for another full review. The earlier files and decisions stay with their product. Only when all requests are accepted may the Creator send the single CBM to Marketing. No requests means no extra steps.

This work has its own restricted file and dashboard views; it does not grant early access to Phase 1 orders or their other files. Only the order’s Creator, Design, Regulation once involved in that product, and Approvers can read it. Admin or Marketing alone cannot. Approver oversight is read-only unless an operational cover action is explicitly chosen. Hosted storage must allow the signed `If-None-Match` request header from the web origin for artwork downloads; normal file grants do not change.
