# Motion Studio first-send funnel

Filter Tracking v2 to production OpenDesign web traffic, excluding internal, bot and test events. Use only `area = motion_composer`. This area is scoped to the Motion landing composer before the first message. Other video modes and later chat turns are excluded. Existing scene, onboarding and template library events remain available for their original reports. Adding them to this funnel would count the same action twice.

| Event | Element | Interpretation |
| --- | --- | --- |
| element_viewed | input_focus | The editor received focus, including focus from a preset. This does not establish typing. |
| element_viewed | template | At least half the card was visible in the foreground, or the user activated it before the visibility callback. Deduplicated by visit and template. |
| element_clicked | scene, inspiration, template | The user picked a scene, starter card or template. Read the preset key from option_value or the template from template_id. |
| element_clicked | manual | First nonempty text input or paste on an independent draft. |
| element_clicked | random, placeholder | Random inspiration and Tab completion are separate source groups. |
| element_clicked | edit_prompt | The user edited a suggested draft. option_value retains its source. |
| element_clicked | send_button, send_enter, send_card, send_auto | A submission attempt, including attempts that require sign-in. |
| element_clicked | send_accepted | The send returned success with a target chat_id. This is the first task submission, regardless of its subsequent rendering outcome. |

Each selection receives an entry_id. The most recent pick wins, including when appended to existing text. Edits preserve the pick until the field is emptied or all text is replaced. No prompt text is sent. Attribution is in memory and scoped to the visit and composer. Restored drafts without a live source use unknown. A login redirect or page close can therefore lose attribution or the acceptance event.

For each source, divide distinct device IDs with a matching acceptance within 30 minutes of the pick by distinct devices that triggered the source during the reporting period. Join on device_id, entry_id and source (the acceptance option_value equals the pick element). Allow the window to cross midnight. A device may explore multiple sources. For task mix, group accepted events in the time period by option_value and deduplicate by chat_id, including unknown. Separate these measures from generated-work success.
