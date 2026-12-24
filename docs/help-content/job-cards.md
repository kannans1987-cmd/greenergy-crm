<!-- article
slug: job-card-two-kinds
category: job_card
title: Numbered job card and field job card: how they fit together
pages: /staff/job-cards, /staff/projects
keywords: job card, field job card, numbered job card, job number, difference, which job card
always: true
sort: 10
-->
# Numbered job card and field job card

They are one continuous record of the same job:

- **Numbered job card**: the project itself, with its job number. It is created from the accepted quotation with **Create numbered job card**. It lives on **Projects & Milestones** and holds the customer and site details, the milestones, the commissioning checklist, payments and invoices. One per job.
- **Field job card**: one for each person working on that project, shown under the project as **Field job cards (team)** and on the **Job Cards** menu. It records the site work: materials issued, daily work logs, manpower, expenses, tests and completion notes.

Milestones say *where the job has got to*; field job cards say *what was done on site, by whom, with what*. Closing the project closes its field job cards.

<!-- article
slug: job-card-field
category: job_card
title: Field job card: what to fill at each stage
pages: /staff/job-cards
keywords: field job card, materials, daily log, work log, manpower, expenses, testing, completion, sign off, stage, photos
always: true
sort: 11
-->
# Field job card: what to fill at each stage

Screen: **Job Cards** → open the card. The bar at the top shows nine stages: **Approved → Generated → Materials → Install → Manpower → Expenses → Testing → Completion → Closed**. Press a stage to open its tab.

Who sees a card: the person it belongs to, managers and the Project Manager. Only **managers and the Project Manager** see **Next Stage →** and **Close & Sign Off Job Card**. Entries can be added while the card is **ACTIVE**.

## Materials: Add Material
| Field | Required | Notes |
|---|---|---|
| **Item Name** | Yes | Panel, Inverter, Battery (48V), Structure, DC Cable, AC Cable, Earth Cable, LA (Lightning Arrester), DCDB, Conduits, Transport, Civil Block, Installation Charge, Other (Custom) |
| **Custom Item Name** | Yes, for Other (Custom) | |
| **No. of Panels**, **Watts per Panel (Wp)**, **Price per Wp (₹)** | Yes, for Panel | Quantity and cost are worked out from these |
| **Quantity** and unit | Yes | |
| **Unit Cost (₹)**, **Supplier**, **Serial / Batch No.**, **Issue Date**, **Notes** | No | |

## Install: Add Daily Log
| Field | Required | Notes |
|---|---|---|
| **Date**, **Time** | No | Today and now by default |
| **Hours** | No | Added to the card's **Total Hours** |
| **Work Done Today** | **Yes** | What was done on site today |
| **Materials Used**, **Observations / Issues** | No | |
| **Site Photos** | No | |

## Manpower: Add Entry
**Worker**, **Date**, **Check In**, **Check Out**, **Hours Worked** (required), **Role**, **Work Summary**.

## Expenses
**Category** (Travel, Tools & Equipment, Safety Equipment, Miscellaneous Supplies, Food & Accommodation, Permits & Inspections, Subcontractor, Equipment Rental, Other), **Amount (₹)** (required), **Description** (required), **Date**, **Vendor**, **Receipt Photo**. Only the CEO or Admin manager can approve an expense.

## Testing
**Test Type** (required: String Test (Voc/Isc), Inverter Power-On, Earthing/Grounding, Load Test, Insulation Resistance, Polarity Check, Grid Synchronisation, Visual Inspection, Performance Test …), **Result** (required: Pass / Fail / Conditional), **Measured Value**, **Expected Value**, **Test Date**, **Notes**, **Test Photos**.

## Completion
**Completion Notes & Remarks**: final notes, remarks and anything pending for handover. Press save to keep them.
<TO FILL: the **Completion Checklist** ticks on this tab are not saved yet. Fix them in the CRM, or tell staff not to rely on them.>

## Closed
A manager or the Project Manager presses **Close & Sign Off Job Card**. The card shows **Job Card Closed** with the sign-off time. Closing the project also closes it.

<!-- article
slug: job-card-numbered
category: job_card
title: Numbered job card: the project page
pages: /staff/projects
keywords: project page, numbered job card, customer details, commissioning checklist, payment schedule, invoice, quality, critical path, costing
sort: 12
-->
# Numbered job card: the project page

Screen: **Projects & Milestones** → open the project.

Who can see a project: managers, the Project Manager, the project's appointed officer, the people on its team, the sales person on its quotation, and people with invoice access.

What is on the page, top to bottom:
1. **This project has no numbered job card yet** (managers only, for projects started before the CRM). Fill in what you know, and the CRM issues the job card and marks the milestones already finished.
2. The project's details: system, order value, customer, site.
3. **Closing the job card**: what is still needed before the project can be completed. See *Closing the job card*.
4. **Cradle-to-grave milestones**. See *Numbered job card: the milestones*.
5. **Commissioning checklist**: for the team and the officer.
6. Critical path, Quality (inspections and NCRs), Job costing (for people with access), invoices and the **Payment schedule** (managers and invoice access).
7. **Field job cards (team)**.

Customer name, mobile, address, capacity, start date, target commissioning, status and notes can be changed by managers, the officer and the Project Manager. Press **Save** after changing them.
