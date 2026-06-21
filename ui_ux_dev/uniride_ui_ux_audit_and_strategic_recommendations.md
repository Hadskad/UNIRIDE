# UniRide UI/UX Audit & Strategic Recommendations

## Audit Basis

This report is based on a review of the current UniRide product documentation and Flutter UI implementation, including the authentication shell, student and rider home flows, ride request journey, ride status screens, payment and wallet surfaces, and settings screens. It combines direct codebase observations with established UX patterns for campus transport, low-bandwidth mobility products, and high-frequency transactional apps.

Key files reviewed included:

- `README.md`
- `project_docs/app_flow.md`
- `lib/app/uniride_shell.dart`
- `lib/app/uniride_theme.dart`
- `lib/features/auth/*`
- `lib/features/student/*`
- `lib/features/rider/*`
- `lib/screens/request_ride_screen.dart`
- `lib/screens/waiting_for_driver_screen.dart`
- `lib/screens/scheduled_ride_status_screen.dart`
- `lib/screens/ride_matched_screen.dart`
- `lib/screens/driver_home_screen.dart`
- `lib/features/pay-receive/*`
- `lib/features/wallet/*`
- `lib/features/settings/settings_screen.dart`

## Executive Summary

UniRide already addresses a real transport coordination problem with meaningful product depth: on-demand rides, shared scheduled rides, driver workflows, wallet flows, and recovery states are all present. The main UX issue is not lack of capability, but the amount of cognitive and operational complexity exposed to users during time-sensitive tasks.

The student journey currently concentrates too many decisions on the request surface: pickup, destination, ride type, seat count, schedule mode, schedule date, and schedule time. The driver journey has stronger operational depth, but the experience blends production tasks with technical diagnostics and status data that ordinary riders should not need to interpret. Across the app, interaction patterns lean heavily on route pushes, dialogs, and snackbars, which makes the experience feel fragmented during high-stress moments such as requesting, waiting, matching, cancelling, and paying.

The strategic direction should be to move UniRide from a feature-first interface to a state-driven product experience. Users should always feel that the app is answering three questions clearly: what can I do now, what is happening now, and what should I do next. The next phase should focus on simplifying decision points, strengthening status communication, unifying navigation behavior, formalizing the visual system, and bringing accessibility and performance standards up to product-grade quality.

## User Flow & Information Architecture

### Observations

- The student home screen combines map interaction, ride setup, scheduling, shared/private selection, seat count, and ride recovery into one dense surface. This is powerful, but it creates high cognitive load for first-time and time-pressured users.
- Shared scheduled rides require multiple dependent selections. This increases the chance of partial configuration states where the system knows something is invalid, but the user learns that only after pressing the primary CTA.
- Student tab navigation behaves like route hopping rather than a persistent app shell. `home`, `pay`, `wallet`, and `settings` open via mixed `push`, `pushReplacement`, and `popUntil` patterns instead of a stable tab model.
- Rider navigation uses an `IndexedStack` model while student navigation uses stacked routes. This role-to-role inconsistency will create more maintenance overhead and a less predictable mental model.
- Role onboarding uses `User` for the student-facing role label, while the rest of the product uses `student` and `rider`. This weakens clarity at the most important identity step in setup.
- Settings includes account management, notification diagnostics, support, wallet PIN management, and rider operational setup in one long list. The information architecture is functional, but not yet grouped around user intent.
- The student header includes a notification button that currently does not lead anywhere, which creates false affordance.

### Recommendations

- Redesign the student request flow as a progressive, state-based sequence:
  1. Confirm pickup and destination.
  2. Choose ride mode.
  3. If shared scheduled is selected, reveal schedule and seat configuration.
  4. Confirm request summary before submission.
- Convert the student app shell to persistent tab navigation with retained state, matching the rider shell model. Each bottom-nav destination should preserve context instead of rebuilding the journey through route stacks.
- Introduce a dedicated "Ride Status Hub" pattern. After a user has any active, queued, matched, or scheduled ride, the app should redirect the user to a single persistent ride-status destination rather than making them rediscover status through recovery buttons or route replacement.
- Rename onboarding role options to the exact language used elsewhere in the product, such as `Student` and `Keke Driver` or `Driver`. Terminology should be stable across auth, home, status, support, and notifications.
- Reorganize settings into clear groups:
  - Account
  - Payments and wallet security
  - Notifications
  - Driver tools
  - Support and legal
- Remove dead-end entry points. If notifications are not implemented yet, hide the header action or replace it with an inbox/updates surface that provides real value.

### Rationale

Campus transport users are often making decisions quickly, outdoors, in glare, with unstable connectivity, and sometimes with one hand while walking. Progressive disclosure reduces decision fatigue and error rates. Persistent navigation and a dedicated ride-status hub reduce re-orientation cost, which is especially important when a user leaves the app and returns while still in an active trip lifecycle.

## Usability & Interaction Design

### Observations

- The current app uses many dialogs and snackbars for validation, state transitions, recovery notices, and destructive confirmations. This works functionally, but it pushes critical feedback into temporary surfaces that can be missed.
- The request flow allows users to configure invalid combinations and learn about restrictions after they attempt submission, such as scheduled rides being restricted to shared rides.
- Long-press map interactions for custom pickup creation are efficient for advanced users, but not discoverable for new users.
- Several high-importance journeys rely on background processes, sync recovery, and refresh actions. The app handles these states technically, but the user-facing messaging can still feel system-centric rather than task-centric.
- The rider home screen includes rich status data, but some of it reads like internal telemetry instead of operational guidance.
- Navigation behavior differs between surfaces. On some student screens, tapping a bottom-nav destination replaces a route; on others, it pushes a new one; in other cases, `popUntil` is used.
- Payment and wallet flows are visually separate from requesting a ride, but they do not yet appear connected through a broader journey narrative such as `ride completed -> fare due -> pay now / pay later -> receipt`.

### Recommendations

- Replace transient snackbar-first validation with inline field guidance and persistent state banners for high-value tasks. Use snackbars only for secondary confirmations.
- Prevent invalid combinations earlier. For example, if scheduled rides are shared-only, disable private mode when scheduling is on and explain why inline.
- Add visible map hints such as `Long-press to save a custom pickup` and provide a fallback button like `Add custom pickup manually`.
- Introduce standard empty, loading, syncing, and error-state components with consistent layout and language across request, wallet, settings, and ride-status surfaces.
- Simplify rider operational messaging:
  - show one clear operational status
  - show one clear next action
  - keep diagnostics behind an expandable `Advanced diagnostics` section or a staging-only developer surface
- Standardize navigation behavior so bottom nav always switches context within the shell, while secondary actions use push navigation.
- Create a stronger payment closure flow with a receipt state, payment success state, and clear next-step guidance.

### Rationale

A usable transport app should feel predictable under pressure. Users should not have to remember rules, infer hidden gestures, or parse backend-oriented messages to continue. Moving feedback closer to the source of the problem reduces error correction time and improves trust, especially when ride timing matters.

## Visual Design & Branding Consistency

### Observations

- UniRide already has a recognizable core palette built around deep blue and gold, but the visual system is still partly implicit rather than fully systemized.
- Typography, casing, and component styling vary between screens. Examples include `UniRide`, `Uniride`, `UNIRIDE`, `SETTINGS`, and `LOGOUT`, alongside different card treatments and button emphasis rules.
- Student and rider bottom navigation components use notably different visual languages. Distinction by role is acceptable, but the current contrast suggests two adjacent products rather than one coherent system.
- Much of the styling is screen-local. This increases the chance of gradual drift in spacing, elevation, radius, field styling, and button hierarchy.
- Some surfaces are visually dense, especially where cards, chips, banners, and actions stack in the same viewport.

### Recommendations

- Formalize a lightweight design system in code with reusable tokens for:
  - spacing
  - radius
  - elevation
  - typography scale
  - semantic colors
  - button hierarchy
  - form field states
- Standardize brand casing and voice. Choose one primary wordmark form, likely `UniRide`, and apply it consistently across headers, splash, auth, and settings.
- Align the student and rider visual systems under one common component language, while allowing role-specific accent behavior rather than fully separate shell aesthetics.
- Establish a more explicit type hierarchy:
  - page title
  - section title
  - status title
  - supporting copy
  - metadata
- Reduce visual competition on high-stress screens by limiting the number of simultaneous emphasis styles. One primary CTA, one supporting CTA, and one state banner should usually be enough.
- Define icon usage rules so icons reinforce meaning instead of serving as decoration only.

### Rationale

Strong visual consistency lowers cognitive load and increases perceived reliability. For UniRide, design cohesion matters because users are making trust decisions: which ride mode to use, whether the request succeeded, whether payment is safe, and whether a driver is truly on the way. A formalized system will also accelerate future implementation quality.

## Accessibility

### Observations

- The app includes some positive accessibility work, including semantic treatment on several interactive controls, but coverage is uneven.
- Some text appears over translucent or gradient-backed surfaces, which can lead to contrast inconsistency depending on device brightness and environment.
- Several controls use small visual elements or compact heights, especially in wallet action areas, chips, and secondary controls.
- Icon-only actions exist without a full surrounding narrative context, which can make intent weaker for screen-reader and cognitive-access users.
- Map-centric interactions can exclude users who cannot easily use precision gestures or who rely on assistive technologies.
- Ride state information is sometimes conveyed through color and transient UI patterns, which can be missed by users with low vision or attention limitations.

### Recommendations

- Audit all core flows against WCAG 2.2 AA, with special focus on auth, ride request, ride status, wallet, and settings.
- Enforce minimum touch targets of 44x44 points for all actionable elements, including compact wallet and header controls.
- Raise contrast on text placed over translucent cards and gradient surfaces. Avoid relying on alpha-blended white text where solid accessible foregrounds would be safer.
- Ensure every icon-only control has a clear semantic label and, where needed, visible helper text.
- Provide non-map alternatives for all essential map actions:
  - searchable pickup lists
  - destination lists
  - manual custom pickup entry
  - current ride location details in text
- Support dynamic type scaling across all primary screens and verify layouts at larger accessibility font sizes without clipping or truncated critical actions.
- Use persistent textual status indicators alongside color, animation, or badges so ride progress remains understandable for all users.
- For the web surfaces, ensure semantic HTML, keyboard access, focus order, and focus visibility are explicitly implemented.

### Rationale

UniRide operates in a real-world mobility context where accessibility directly affects safety, independence, and confidence. An accessible transport app is not only more inclusive; it is also clearer for every user under time pressure, low light, glare, poor network conditions, and divided attention.

## Performance & Responsiveness

### Observations

- The map is a first-class part of both student and rider home screens, which is useful but expensive. This can impact startup smoothness, memory use, and perceived speed on low-end Android devices.
- Several flows perform loading, sync, recovery, and status reconciliation at screen entry. This improves resilience, but can make screens feel reactive rather than fast if visual loading states are not carefully staged.
- Multiple screens are designed responsively, but the app still contains dense content areas that may become compressed on smaller devices or at larger text scales.
- The product context implies real usage under unstable campus connectivity. Performance perception is therefore as important as actual network timing.

### Recommendations

- Prioritize perceived performance on the home surfaces:
  - render key controls before heavy secondary content
  - use skeleton placeholders instead of blank waits
  - defer non-critical diagnostics and secondary panels
- Cache and preserve state between bottom-nav destinations so users returning to home, pay, or wallet do not feel like the app is restarting.
- Use optimistic UI carefully for request submission, ride state refresh, and wallet status, paired with visible sync states rather than silent background work.
- Stress-test layouts on small Android screens, taller aspect ratios, landscape mode, and enlarged text settings.
- Define explicit offline UX states:
  - offline but safe to continue
  - offline and request queued
  - offline and action blocked
  - reconnecting and syncing
- Review map rendering, large list behavior, and status polling/recovery surfaces for opportunities to reduce redraw pressure and improve continuity.

### Rationale

In transport products, users judge performance by how quickly they gain confidence, not only by raw milliseconds. A fast-feeling UniRide experience should always show progress, preserve context, and make offline conditions legible rather than surprising.

## Proposed Next Steps & Prioritization

### Quick Wins: High Impact, Low to Medium Effort

- Convert student bottom navigation to a persistent shell model instead of mixed push/pop navigation.
- Rename onboarding role labels and standardize product naming/casing across screens.
- Remove or disable non-functional notification entry points.
- Add inline helper text and proactive disabling for invalid ride-request combinations.
- Replace critical snackbar-only errors with inline banners on request and ride-status screens.
- Add visible guidance for custom pickup creation and other hidden gestures.
- Tighten accessibility basics: touch targets, contrast, semantic labels, and dynamic type checks.

### Medium-Term Projects: High Impact, Medium Effort

- Redesign the student request flow into a progressive multi-step or staged single-screen experience.
- Build a unified ride-status hub for queued, waiting, matched, scheduled, and active states.
- Reorganize settings into clearer intent-based groups and separate advanced diagnostics from mainstream settings.
- Create a reusable component and token system for typography, spacing, cards, banners, and CTA hierarchy.
- Build a more explicit payment completion flow with confirmation, receipt, and recovery states.

### Long-Term Strategic Initiatives: Very High Impact, Higher Effort

- Establish a full design system and UX governance process shared across student, rider, and web/admin surfaces.
- Introduce journey-based analytics for drop-off, cancellation, payment success, and recovery effectiveness.
- Conduct moderated usability testing with real students and drivers around:
  - morning lecture rush scheduling
  - on-demand evening pickup
  - shared ride seat selection
  - driver online/offline management
  - wallet top-up and fare payment
- Create formal accessibility QA gates and low-end Android performance budgets before major releases.

### Recommended Phased Approach

#### Phase 1: Stabilize Core Clarity

- simplify terminology
- fix navigation consistency
- remove dead ends
- improve validation and feedback
- address the most visible accessibility issues

#### Phase 2: Simplify Core Journeys

- redesign the request flow
- unify ride-status handling
- tighten payment closure
- restructure settings

#### Phase 3: Systemize and Scale

- implement design tokens and reusable patterns
- add analytics-backed UX iteration
- expand accessibility and performance governance across platforms

## Closing Perspective

UniRide has strong product relevance and unusually good functional ambition for a campus transport app. The next UX milestone is not adding more surface area, but making the existing capability feel calmer, clearer, and more trustworthy. If UniRide consistently helps users understand what is happening, what they need to do next, and whether the system is working on their behalf, it will feel dramatically more mature without requiring a radical product rewrite.
