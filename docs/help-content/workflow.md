<!-- article
slug: workflow-overview
category: workflow
title: The whole journey, from enquiry to service
keywords: process, flow, enquiry, quotation, job card, milestones, handover, workflow, செயல்முறை
always: true
sort: 1
-->
# The whole journey, from enquiry to service

Every customer's job moves through the CRM in one continuous line. Each step hands over to the next:

1. **Enquiry**: a new row on **Quotations** with status **New enquiry**. It comes from the website, from **Log phone enquiry**, or from sales staff.
2. **Quotation**: a manager gives out the three jobs. The quotation is prepared, approved by the CEO, shared with the customer and followed up until the customer accepts. See *Enquiry to job card*.
3. **Numbered job card**: a manager presses **Create numbered job card** on the accepted quotation. This creates the project with its job number and the cradle-to-grave milestones, on **Projects & Milestones**.
4. **Milestones**: the project's officer, the Project Manager and the managers update each milestone (status, planned and actual dates, note) from order confirmation to warranty registration. See *Numbered job card: milestones*.
5. **Field job cards**: each person who works on the site has a field job card under the project, on **Job Cards**. Materials issued, daily work logs, manpower, expenses and tests are recorded there. See *Field job card*.
6. **Closing**: the project can be set to **Completed** only when everything on the **Closing the job card** list is recorded. Closing the project also closes the team's field job cards.
7. **Service life**: first service, maintenance contract (**Service & AMC**) and end of life stay open after closing.

**Tasks** (on **My Tasks**) can be given at any step for any piece of work, linked to the project with **Link to project…**.

<!-- article
slug: workflow-enquiry-to-job-card
category: workflow
title: Enquiry to job card (quotation stages)
pages: /staff/quotations, /staff/quotations/board, /staff/quotations/new, /staff/quotations/enquiry
keywords: quotation, enquiry, lead, site visit, CEO approval, hot, cold, follow-up, customer accepted, convert, மதிப்பீடு
always: true
sort: 2
-->
# Enquiry to job card (quotation stages)

Screen: **Quotations**. Each quotation shows its step at the top: **Site visit → Quotation → CEO approval → Shared with customer → Follow-up · hot / cold → Customer accepts → Numbered job card → Milestones**.

| Step | Status on screen | Who does it |
|---|---|---|
| 1 | **New enquiry** | Website, **Log phone enquiry**, or sales staff |
| 2 | **Sales review** / **Site details pending** | A manager (CEO, Admin manager, Sr / Jr Admin Manager) gives out the three jobs: **Site visit & customer meeting**, **Prepares the quotation**, **Follows up with the customer** |
| 3 | **Site visit scheduled** → **Site visit done** | Managers schedule it. The site-visit person or the preparer records the visit. |
| 4 | **Technical review** / **Draft** / **More info requested** | The person preparing the quotation edits it and submits it |
| 5 | **Waiting for CEO approval** | **CEO only**: approve, send back, or reject (**Rejected**) |
| 6 | **Approved — ready to share** | The preparer or the follow-up person shares it with the customer |
| 7 | **With customer** | Follow-ups, marking the lead **HOT** or **COLD**, then **accepted** or **lost** (**Lost / cancelled**) |
| 8 | **Accepted by customer** / **Advance pending** | — |
| 9 | **Job card created** | A manager presses **Create numbered job card** |

Rules the CRM checks:
- **Create numbered job card** works only when the customer has accepted **and** the quotation is marked **HOT**.
- Follow-ups are suggested 1, 3, 7, 14 and 30 days after sharing. HOT suggests the next contact tomorrow; COLD suggests in a week.
- After approval the preparer can **revise** the quotation. Managers can **reopen** a lost or rejected one.
- Deleting a wrong or duplicate quotation is for the CEO, or people the CEO gave "Quotations: edit & delete", and only while no job card exists.

<!-- article
slug: workflow-milestones
category: workflow
title: Numbered job card: the milestones
pages: /staff/projects
keywords: milestone, project, numbered job card, job number, overdue, PM Surya Ghar, DISCOM, net meter, commissioning, subsidy, handover
always: true
sort: 3
-->
# Numbered job card: the milestones

Screen: **Projects & Milestones** → open the project → **Cradle-to-grave milestones**.

Who can update: managers (CEO, Admin manager), the project's appointed officer and the Project Manager. Everyone else sees them read-only.

Each milestone has **Status**, **Planned**, **Actual** and **Note**. Status is one of **Not started**, **In progress**, **Done**, **Blocked** or **Not applicable**. A milestone past its planned date and not Done shows **OVERDUE**.

To update:
1. Change the **Status**, the **Planned** or **Actual** date, or the **Note** of each milestone.
2. Press **Save** at the bottom. It shows how many changes are waiting, e.g. **Save (3)**.
3. Any milestone that was not saved shows **Not saved:** with the reason.

The milestones, in order:

| Phase | Milestones |
|---|---|
| Order & approvals | Order confirmed, advance received · Detailed site survey & shadow analysis · Engineering design & BOM frozen · PM Surya Ghar application (subsidy jobs) · DISCOM feasibility / metering application |
| Procurement & installation | Materials ordered · Materials delivered at site · Mounting structure erected · Panels installed · Inverter, cabling, earthing & LA · Pre-commissioning tests |
| Grid connection | Work completion report & DISCOM inspection · Net meter installed & grid synchronised · Commissioning certificate issued |
| Subsidy | Subsidy claim submitted · Central subsidy credited · State subsidy claimed & credited |
| Handover | Final payment received · Handover to customer · Warranties registered |
| Service life | First maintenance visit · Maintenance contract running |
| End of life | Decommissioning / recycling |

**Not applicable** needs a reason in the **Note** before the project can be closed. Subsidy milestones on a non-subsidy job are the exception.

<!-- article
slug: workflow-closing
category: workflow
title: Closing the job card (project)
pages: /staff/projects
keywords: close, completed, closure, handover, finish project, மூடு
sort: 4
-->
# Closing the job card (project)

On the project page, the **Closing the job card** box lists what is still needed. The **Project status** can be set to **Completed** only when the list is empty:

- **Customer name**, **Customer mobile number**, **Site address**, **System capacity (kWp)** and **Start date** are filled in.
- Every milestone is **Done**, or **Not applicable** with a reason in the note. **First maintenance visit**, **Maintenance contract running** and **Decommissioning / recycling** are not needed for closing.
- The **Commissioning checklist** is completed.
- No payment is still due on the payment schedule (each one paid or waived).

When the list is empty, set **Project status** to **Completed** and press **Save**. The team's field job cards close with it.
