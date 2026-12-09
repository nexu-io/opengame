import type { HubShowcaseCase } from '../modelHubs';
import type { StudioDestination } from '../creativeStudios';

export interface ModelHubTemplateEntry {
  id: string;
  title: string;
  tag: string;
  poster: string;
  aspectRatio: number;
  prompt: string;
  author?: string;
  sourceUrl?: string;
}

const CDN = 'https://banana3.live/showcase/aesthetic/';
const TAGS = ["High Tension", "Cinema & Surreal", "Fashion & Portrait", "Architecture & Space", "Product & 3D", "Craft & Nature"] as const;

type Nb3Row = readonly [id: string, title: string, tagIndex: number, file: string, aspectRatio: number, prompt: string];

/**
 * Curated high-aesthetic templates for the Nano Banana 3 model hub (`/model-hub/nano-banana-3`).
 * 271 visually QA'd templates hosted on Cloudflare CDN (`banana3.live/showcase/aesthetic/*`).
 */
const ROWS: readonly Nb3Row[] = [
  [
    "nb3-211",
    "Freediver Piercing Swirling Silver Bait-Ball Tunnel",
    0,
    "nb3-211.webp",
    1.0,
    "massive swirling bait ball of silver fish forming a dark tunnel, silhouetted freediver with long fins swimming through a bright sunlit opening, deep ocean blue water"
  ],
  [
    "nb3-059",
    "Swiss Red Cable-Car Visor Couture",
    2,
    "nb3-059.webp",
    1.0,
    "Square album cover, 1:1. Photorealistic high-end couture fashion editorial photograph, dark luxury, cinematic, surreal but real, shot in a studio on medium format. Not an illustration, not a drawing. Instantly readable at small size, no text, no logos, no flowers.\n\nFixed mood: one model, one strong silhouette, one dominant colour that floods the whole frame (backdrop, light and part of the styling); everything else black, white, silver or skin. Dramatic light: one hard key light, deep shadows, a crisp rim light. The eyes are closed or hidden.\n\nFixed signature: headphones are always present, but reinvented as part of the couture; somewhere a touch of black-and-white op-art pattern.\n\nSong idea: the steepest cable car in the world, pulling her up toward the summit.\nCouture concept: she is suspended from the cable: dozens of fine taut steel cables run from her shoulders and high collar up out of the top of the frame, as if the whole figure is being lifted to the summit; a sculptural black coat with sharp shoulders.\nFace: the upper half of her face hidden behind a sleek mirrored silver visor shaped like the panoramic window of a cable car cabin, reflecting snowy peaks; lips deep red.\nPose and gesture: frontal, chin lifted, both hands raised to chest height with long fingers spread gently, gloved in black leather, as if feeling the climb.\nHeadpiece: none besides the visor; her sleek black hair pulled back tightly.\nHeadphones: built into the visor as two glossy silver cable-car pulley wheels over the ears, one with a black-and-white op-art spiral face.\nFraming: half body, centred, filling about 70% of the frame.\nDominant colour: vibrant Swiss crimson red, a deep seamless red backdrop darker toward the edges, red light spilling over the steel cables."
  ],
  [
    "nb3-202",
    "Desert Fire Vortex & Night Sky Ember Storm",
    0,
    "nb3-202.webp",
    1.0,
    "Silhouette of a figure in a hard hat on a flat desert, massive fire blazing on the left, glowing orange fire vortexes, thousands of bright embers filling a deep blue night sky, distant mountain silhouettes, heavy film grain, dramatic high-contrast cinematic lighting"
  ],
  [
    "nb3-270",
    "Sleek Black Horse Mid-Gallop Through Silvery Dust",
    0,
    "nb3-270.webp",
    1.0,
    "A sleek black horse mid-gallop across a dusty terrain enveloped in dense silvery mist. Captured in sharp profile, the muscular equine is suspended in mid-air with front legs bent and hind legs extended, kicking up a trail of dark dust. Its dark coat contrasts sharply against the pale environment, and its mane and tail whip wildly backward. A distinct white marking rests on its face. The background features faint, motion-blurred silhouettes of tall trees looming through heavy fog. The cinematic composition utilizes a cool, monochromatic color palette of deep blacks and icy grays, illuminated by soft, diffused lighting that enhances the moody, ethereal atmosphere."
  ],
  [
    "nb3-013",
    "Nacreous Oyster Shell Coupe at Blue Hour",
    1,
    "nb3-013.webp",
    1.7797,
    "A front-left three-quarter low-angle tracking shot, captured with a 28mm lens, frames a surreal automotive scene featuring a gigantic open oyster shell styled as a vehicle, sweeping through a broad coastal road corner at blue hour. The oyster shell forms both the chassis and passenger well, with rugged gray ridges on the outside and a luminous mother-of-pearl interior highlighted by warm recessed lighting wrapping the shell’s edge. Both upper and lower shell halves are distinct, with the upper portion towering upward and backward from a natural hinge behind the driver, creating a dramatic nacreous backdrop. The wheels—four massive, perfectly smooth spherical pearls—sit within thin, polished-gold bearing cages directly attached to the lower shell, their glossy, pearlescent surfaces mirroring the cool road surface, distant coastal lights, and the darkened ocean. A well-dressed adult woman, her hair blasting sideways, wears a pearl-white tailored jumpsuit, oversized dark sunglasses, and pale driving gloves as she grips a small gold steering wheel. Her low, relaxed driving posture and the composition's dynamic diagonal reinforce the car’s aggressive cornering stance, captured mid-slide with water spraying out from the clam’s path. Twin subtle headlights flare between the deep front shell ridges, and the iridescent organic forms maintain convincing weight, shadows, textures, and reflections, while a high-end rose-gold cockpit light and the driver’s skin contrast with blue-gray dusk tones. The background features a blurred, horizontally streaked ocean and distant string lights beneath an overcast sky, contributing to the overall cinematic, physically plausible atmosphere reminiscent of a luxury car campaign photographed with outstanding digital sharpness, restrained grading, and natural materials."
  ],
  [
    "nb3-264",
    "Low-Angle Red Sports Car & Glowing Sparks Tracking Shot",
    0,
    "nb3-264.webp",
    1.0,
    "An extreme close-up tracking shot along the side of a glossy red sports car speeding down a slick asphalt road. Framed from a low angle on the driver's side, the sleek door panel and side mirror are sharply focused against a heavily motion-blurred background. High-speed horizontal streaks of glowing orange sparks and scattered debris cut through dense, smoky haze ahead. Warm golden light reflects off the polished red paint, contrasting with deep shadows. Silhouetted pine trees line the distant roadside. The cinematic rendering features a shallow depth of field, prominent film grain, and anamorphic light flares to emphasize intense velocity and a high-stakes atmosphere."
  ],
  [
    "nb3-176",
    "Stage Performer in Exploding Golden Powder Cloud",
    0,
    "nb3-176.webp",
    1.0,
    "A performer stands on a dark stage with arms outstretched horizontally, enveloped in a massive exploding cloud of fine powder. A single intense beam of warm light cuts diagonally from the upper right, illuminating the suspended dust particles with a golden-white glow. The figure wears dark sleeveless attire and trousers, head bowed slightly forward as the ethereal dust billows around the torso and legs. The surrounding environment is entirely black, creating a stark high-contrast chiaroscuro effect. Fast shutter speed dramatically freezes the chaotic motion of the powder, emphasizing the dynamic energy and theatrical composition of the glowing cloud."
  ],
  [
    "nb3-221",
    "Red-Lit Jagged Rocks Battered by Fiery Storm Waves",
    0,
    "nb3-221.webp",
    0.558,
    "Jagged rocks glowing with intense red light are battered by turbulent waves in a dramatic seascape. A red beacon tops a distant craggy island beneath a stormy sky that shifts from ominous dark clouds to a diffused golden glow, with tiny birds flying through the fiery, luminous atmosphere."
  ],
  [
    "nb3-253",
    "Hexagonal Brutalist Fortress & Glacial Fjord Skybridge",
    0,
    "nb3-253.webp",
    1.0,
    "massive hexagonal brutalist fortress in a steep glacial fjord, frozen tundra and jagged ice cliffs, suspended glass skybridge over dark icy water, deep twilight, stark blue shadows, extreme low-angle perspective, cinematic wide shot, monolithic scale, hyper-realistic architectural rendering"
  ],
  [
    "nb3-204",
    "Chiaroscuro Modern Samurai Katana Grip",
    0,
    "nb3-204.webp",
    1.0,
    "Editorial fashion photograph of a male samurai reimagined in modern athletic wear, long black hair worn loose and flowing rather than tied, framing a strong weathered face lit from one side. Deconstructed armor built from matte black technical fabric and crimson silk panels with metallic gold embroidered detailing, echoing traditional lamellar plating reworked into quilted performance panels. Obi-style sash reworked as a structured elastic waist wrap. Katana held in a dynamic ready grip, blade catching a sliver of light. Warm golden-brown backdrop with deep vignette falloff into shadow, single hard directional light raking across the face and armor, dramatic chiaroscuro contrast. Dynamic kneeling or mid-motion athletic pose, fabric and sleeve panels flaring with movement. Sportswear detailing — visible technical stitching, mesh panels, subtle racing-stripe seams echoing traditional lacquer lines. Shot on digital medium format, tack-sharp focus, rich saturated color blocking of black, crimson, and gold against the warm amber background. Composition off-center, high-energy editorial campaign aesthetic. 4:5 aspect ratio."
  ],
  [
    "nb3-163",
    "Headfirst Plunge into Radial Underwater Sunburst",
    0,
    "nb3-163.webp",
    1.0,
    "Extreme low-angle underwater perspective looking up at a silhouetted figure diving headfirst. A blinding sunburst pierces the agitated surface directly behind the diver, casting intense radial light rays. Small slender fish scatter through the deep teal water around the central figure. Swirling white foam and bubbles texture the upper region, while a dark rocky seabed anchors the bottom edge. The composition features high contrast and dramatic backlighting."
  ],
  [
    "nb3-271",
    "Galloping Herd in Golden Dust & Backlit Haze",
    0,
    "nb3-271.webp",
    0.558,
    "A massive herd of horses gallops through thick dust illuminated by intense golden backlight. Foreground horses appear as dark silhouettes in deep brown and black, while background animals fade into a luminous amber haze. Telephoto compression and dramatic lighting create a layered, cinematic sense of motion and scale."
  ],
  [
    "nb3-178",
    "Crimson Flare Illuminating Ice Cave Stalactites",
    0,
    "nb3-178.webp",
    1.0,
    "A solitary explorer stands inside a dark ice cave, holding aloft a blazing flare that bathes the cavern in an intense crimson glow. The person wears a bulky orange parka, a trapper hat, and dark snow pants, stepping across shattered ice slabs. Thousands of jagged, translucent ice stalactites hang densely from the ceiling, their crystalline textures glowing vivid pinkish-red. Thick smoke billows from the bright white light source, creating a dramatic, high-contrast atmosphere. The wide-angle composition emphasizes the vast scale of the rugged frozen environment against deep black shadows."
  ],
  [
    "nb3-223",
    "Colossal Whale Shark & Tiny Freediver Scale",
    0,
    "nb3-223.webp",
    0.558,
    "A massive whale shark descends into deep blue ocean water, its dark skin patterned with stark white spots. The creature's sweeping tail and prominent dorsal fin dominate the lower frame. High above near the undulating, sunlit surface, a silhouetted freediver in a dark wetsuit and long fins swims horizontally. Shafts of sunlight filter down through the vast water column, emphasizing the immense scale difference between the tiny diver and the gentle giant in this wide-angle underwater photograph."
  ],
  [
    "nb3-263",
    "Cyan-Tinted Speeding Car & Billowing Smoke Blur",
    0,
    "nb3-263.webp",
    1.0,
    "A car in the center foreground is enveloped by intense horizontal motion blur in a high-contrast, cyan-tinted monochromatic urban scene. The vehicle anchors the composition, its form rendered dynamic by aggressive, sweeping directional blur that drags bright, luminous highlights across its surface. Thick plumes of smoke billow outward from the left side of the car, their volumetric shapes stretched into glowing, streaking trails of icy white and pale teal. In the background, towering buildings rise to frame a distinct central gap, their vertical architectural lines softened by the pervasive kinetic blur and merging into deep, pitch-black shadows. The entire environment features stark contrasts between these deep black shadows and blown-out, silvery-cyan light streaks. Dramatic, directional lighting illuminates the dense smoke and architectural silhouettes, creating a moody, high-tension atmosphere. A fine photographic grain permeates the image, enhancing the sleek, high-speed aesthetic of the heavy motion blur effect."
  ],
  [
    "nb3-190",
    "Red Flare Glow Against Snowy Geothermal Smoke",
    0,
    "nb3-190.webp",
    1.0,
    "A silhouetted figure stands on a snowy landscape dominated by towering, dark plumes of geothermal steam. On the right, a fiercely glowing red and orange light pierces the dense vapor, illuminating the person's outline. Cinematic, high-contrast lighting juxtaposes this intense warmth against the cold, deep blue and purple twilight sky, creating a dramatic, moody atmosphere."
  ],
  [
    "nb3-008",
    "Derelict Radio Telescope Desert & Ringed Planet",
    1,
    "nb3-008.webp",
    0.7491,
    "Gouache and oil painting in the style of a 1970s science fiction paperback cover, visible brushwork and dry-brush texture. A vast ochre desert where gigantic derelict radio telescope dishes lie half-buried in dunes, receding in a line to the horizon, their white panels cracked and sand-blasted, lattice struts rusting. Foreground: the rim of the nearest tilted dish, big as a stadium, holding a still pool of rainwater. One tiny traveller with a single red umbrella stands on the rim looking down. In the pale teal daytime sky hangs an enormous ringed planet. The pool in the dish, and only the pool, reflects a deep night sky full of stars that breaks into small square pixels at its edge. Long late-afternoon shadows, quiet lonely mood. Palette limited to ochre, dusty teal, bone white and one accent of red."
  ],
  [
    "nb3-210",
    "Bamboo Sunset Samurai Silhouette",
    0,
    "nb3-210.webp",
    1.7797,
    "a samurai (or kendo practitioner) in quiet contemplation, silhouette against a soft, glowing sunset, bamboo forest in background, cinematic, powerful yet serene, volumetric light"
  ],
  [
    "nb3-226",
    "White-Hot Anvil Impact & Radial Spark Burst",
    0,
    "nb3-226.webp",
    0.667,
    "hands forging glowing hot metal on an anvil, holding metal tongs and a shaping tool, explosive white-hot center emitting a shower of bright orange sparks and thick smoke, extreme radial motion blur pulling focus to the impact point, heavy chromatic aberration with red and cyan fringing along the edges, dark blurred industrial forge background, dynamic kinetic energy, high contrast action photography"
  ],
  [
    "nb3-159",
    "Garage Door Abyssal Waterfall",
    0,
    "nb3-159.webp",
    1.5,
    "Ultra-photorealistic cinematic photograph, 16:9. Wide side view of an ordinary suburban garage interior: concrete floor, tool wall, bicycles, shelves of paint cans, an old green car parked inside. The metal roll-up garage door has just been raised. Right at the threshold, where the driveway should be, the floor ends at the edge of a colossal waterfall: a massive river roars past just outside and plunges hundreds of metres into a misty canyon, rainbows in the spray, jungle cliffs far away.\n\nCold mist blows into the garage, wetting the floor and the car's windshield. The owner, a man in his fifties in a bathrobe and slippers, stands one step from the edge holding a coffee mug and the door remote, his face turned three-quarters toward the camera, blinking in disbelief, hair blown back by the wind.\n\nShot on ARRI Alexa 65, 24mm lens, deep focus, flat warm garage light against bright cold daylight and mist. Physically accurate water, spray, concrete, metal, fabric. Looks like an actual photograph. Absolutely photorealistic, no CGI, no cartoon. Only one man. No text, no logos, no license plate text, no lens flares."
  ],
  [
    "nb3-161",
    "Foggy Magenta Fencers Duel & Prismatic Flare",
    0,
    "nb3-161.webp",
    0.667,
    "Two fencers in white protective uniforms and wire-mesh masks engage in a dramatic duel enveloped by thick atmospheric fog and a heavy magenta color wash. The fencer on the left lunges forward, extending their right arm and weapon toward the opponent. The fencer on the right stands in a defensive posture holding their blade. An intense, blinding white spotlight dominates the dark background directly between them, diffusing bright pink light through the haze. The severe backlighting creates a prominent, prismatic lens flare with iridescent rainbow rings that refracts across the foreground, obscuring the intersecting blades and adding a cinematic, high-contrast glow to the shadowy scene."
  ],
  [
    "nb3-015",
    "Cloud-Ocean Marble Causeway Pilgrimage",
    1,
    "nb3-015.webp",
    1.7684,
    "Vertical 9:16 high-angle aerial view straight down a razor-straight white marble causeway with gold balustrades, suspended in an ocean of rose-cream cumulus at twilight and stretching a hundred miles to a vanishing point. Thousands of identical figures in royal-blue velvet cloaks and gold-crested helmets march in flawless ranks, shrinking to specks. On the left, a titanic curved blade-like structure of lapis-blue metal engraved with gold orbital diagrams and ancestral script towers out of frame, its tip curling like a crescent. On the right, a gas-giant planet with swirling turquoise, amber and rose storm bands fills a third of a star-filled sky. Low backlit sun, glowing cloud rims, long shadows cast by every figure across the marble, razor-sharp architectural detail. Palette: cobalt, gold, peach-cream, turquoise. IMAX 70mm, 8K, ethereal and vertigo-inducing. Mood: serene pilgrimage toward something far too large to comprehend."
  ],
  [
    "nb3-215",
    "Massive Dark Sea Stack Engulfed in Spray & Birds",
    0,
    "nb3-215.webp",
    0.667,
    "massive dark sea stack rising from turbulent ocean, explosive white waves crashing against black rock, towering sea spray engulfing the base, scattered white seabirds flying through heavy mist, deep moody blue-grey palette, stark contrast, immense scale, dramatic seascape photography"
  ],
  [
    "nb3-179",
    "Long-Exposure Dancer Purple & Peach Kinetic Trails",
    0,
    "nb3-179.webp",
    1.0,
    "long exposure photograph of a dancer in rapid motion, heavy motion blur creating abstract sweeping trails of purple and warm peach light extending horizontally, distorted human figure emerging from the kinetic blur, bare foot stepping on a dark faintly reflective floor, pitch black background, ethereal fluid movement, dramatic high contrast lighting, abstract kinetic energy, fluid dynamics in photography"
  ],
  [
    "nb3-244",
    "Brutalist Megastructure Canyon & High Catwalk",
    0,
    "nb3-244.webp",
    0.558,
    "A brutalist megastructure forms a deep canyon of massive beige panels and dark metal scaffolding. A tiny figure stands on a projecting catwalk overlooking a shadowed chasm crossed by lower bridges. A patch of cloudy blue sky contrasts the muted gray architecture. The wide cinematic view emphasizes immense scale and atmospheric depth."
  ],
  [
    "nb3-225",
    "Cumulonimbus Violet Lightning Strike",
    0,
    "nb3-225.webp",
    1.791,
    "Ultra-photorealistic cinematic photograph of massive thunderstorm clouds filled with violet lightning, widescreen 16:9.\n\nThe entire frame contains only the storm sky. Towering charcoal-grey and deep blue cumulonimbus clouds form layers with convincing atmospheric depth. Dark cloud masses alternate with translucent curtains of rain and softly illuminated vapor.\n\nA powerful branching lightning bolt stretches diagonally across the central cloud mass. Its brilliant near-white core is edged with violet. Smaller electrical branches spread through the surrounding clouds, illuminating them from within with soft lavender flashes.\n\nPhysically believable light scattering: clouds nearest the lightning become luminous pale violet, while thicker foreground clouds retain deep shadows. Preserve detail around bright flashes without blown-out highlights or excessive bloom.\n\nNatural photographic cloud textures, smooth tonal gradients, realistic exposure, clean image quality. Dramatic dark fantasy atmosphere captured like a real storm photograph.\n\nNo ground, ocean, horizon, buildings, people, text, borders, or watermark. No grain, visual noise, oversharpening, neon outlines, illustration, anime, or artificial CGI appearance."
  ],
  [
    "nb3-219",
    "Techwear Silhouette Before Erupting Volcano",
    0,
    "nb3-219.webp",
    0.5625,
    "Camera setup: ultra-wide cinematic fashion shot, low angle perspective, 35mm lens, dramatic scale emphasizing a massive erupting volcano behind the subject, slight atmospheric haze and volcanic particles in the air, high-resolution cinematic realism Lighting: intense volcanic backlight from glowing lava creating a bright red halo, cool blue rim light illuminating the model from the front, high contrast fashion lighting with reflective highlights Model description: KAI, iconic futuristic fashion figure, confident presence, standing alone in front of a colossal erupting volcano, modern cinematic hero aesthetic, sharp facial features, powerful stance Pose: standing on a dark volcanic ridge looking forward with calm confidence, one foot slightly forward as wind moves the outfit, heroic silhouette against the eruption Outfit: avant-garde futuristic fashion outfit, sleek techwear coat with structured shoulders, dark matte fabrics with subtle reflective textures Accessories & props: minimal futuristic gloves and visor-style sunglasses reflecting the lava eruption Background: gigantic erupting volcano filling most of the frame, explosive lava wall glowing bright red with smoke and ash rising dramatically behind the subject Mood & Aesthetic: iconic cinematic fashion campaign, epic scale, dramatic contrast between calm human figure and violent natural power, surreal volcanic atmosphere Color palette: deep cool blues, cold steel tones, black volcanic rock contrasted with intense glowing crimson red lava Framing: subject positioned in lower center of the frame appearing small against the massive lava eruption, cinematic composition emphasizing scale and drama."
  ],
  [
    "nb3-193",
    "Backlit Flowing Garments & White Dust Burst",
    0,
    "nb3-193.webp",
    0.667,
    "figure in dark flowing garments creating a burst of white dust on barren ground, vast desolate rocky plain, massive sheer mountain cliff background, heavily backlit by sun peaking over the ridge, cinematic wide-angle photography, cool desaturated blue tones"
  ],
  [
    "nb3-231",
    "Selective-Color Grass Ring Wildfire",
    0,
    "nb3-231.webp",
    1.5,
    "A candid iPhone-style photograph taken from a low angle, focusing on a small circular patch of bright orange and yellow flames burning vividly in the middle of a vast field of dry grass rendered in black and white. The surrounding grass textures are sharply detailed in grayscale, with gentle smoke rising softly from the fire. Moody, cinematic ambient lighting creates natural soft shadows and a subtle vignette, while a delicate grain adds to the authentic, spontaneous feel. The framing and perspective emphasize genuine intimacy with the natural elements, capturing a sharp contrast that draws attention to the fire within the monochrome landscape."
  ],
  [
    "nb3-187",
    "Weightless Abyss Suspension Beneath Fractured Light",
    0,
    "nb3-187.webp",
    1.0,
    "A silhouetted figure floats weightlessly beneath the rippling surface of deep blue water, viewed from directly below. The swimmer extends their arms and bent legs, starkly backlit by a brilliant sun. Undulating waves fracture the intense white light, creating dramatic high-contrast refractions in the aquatic abyss."
  ],
  [
    "nb3-026",
    "Bank Vault Doorway to Medieval Arrow Volley",
    1,
    "nb3-026.webp",
    1.7797,
    "35mm live-action film still, 35mm medium shot at eye level inside a sleek modern bank vault, framed at a three-quarter angle showing the heavy circular steel vault door swung wide open on its hinges, with stacked gold bars and safety deposit boxes visible on the dark interior walls. A uniformed bank security guard with a flashlight in hand stumbles backward onto the concrete floor in shock as a battle-worn medieval knight in dented plate armor and a mud-stained red cape stands right inside the circular vault threshold with his back to the camera, raising a scarred wooden shield against a dense volley of hundreds of flaming and wooden arrows frozen mid-air just inches from the open vault door. Cold overhead LED vault strips clashing with dramatic, smoky grey-gold battlefield daylight and warm ember sparks pouring straight through the circular steel doorway onto the guard's face and vault floor. Authentic 35mm film grain."
  ],
  [
    "nb3-174",
    "Stepping Out of Three-Story Canvas",
    0,
    "nb3-174.webp",
    1.7797,
    "Majestic cinematic photograph inside a vast, dim, cathedral-like museum hall at night — monumental, reverent, built on one impossible thing: a woman stepping out of a painting into the real world. The hall is enormous and hushed: soaring dark marble columns, a coffered ceiling lost in shadow, polished stone floor, a single small brass gallery lamp glowing dimly on a far wall — everything cool, blue-grey, photoreal and deeply shadowed. Standing on the museum floor, leaning slightly back against the wall, an immense ornate gilded picture frame three storeys tall, its carved gold catching the light, the canvas within it a magnificent impressionist oil painting rendered in thick visible impasto brushstrokes — a golden wheat field bending in the wind beneath a colossal sky of heavy sculpted white and cream clouds, blazing painted sunlight breaking through, the canvas weave and palette-knife ridges clearly visible in the paint. And from the very center of that painted surface, a woman is emerging — stepping out of the canvas into the museum, one bare foot already reaching down onto the dark marble floor, the other still within the painting, her body passing through the canvas surface as if through the surface of water, arms opening wide and head lifted high in a serene, majestic, triumphant pose, hair streaming back. Her transformation runs outward across the boundary: the parts of her still inside the canvas are made of thick oil paint — her trailing arm and hair breaking apart into bold sweeping strokes of gold, white and umber impasto, dissolving into the painted wheat behind her — while the parts that have crossed into the museum are fully photoreal: real skin, real flowing white fabric, real strands of hair, catching the cool museum air. Where she passes through, the paint surface ripples and drips in thick glossy runs of gold pigment down onto the marble floor, and brilliant warm painted sunlight floods out of the canvas around her, pouring in a great shaft across the dark museum floor, dust motes drifting in the golden beam. Grand, majestic cinematic grade — cold blue-grey museum shadow against blazing warm gold painted light, deep clean shadows, monumental scale and stillness, her emerging figure the radiant heart of the frame. Captured with a wide-latitude cinema look and a vintage anamorphic character at a wide aperture — the woman and the canvas surface tack-sharp, the vast hall falling into soft dark depth, gentle halation on the golden glow, fine theatrical 35mm grain across marble, gilt, skin and thick paint. A real photographic frame from a real cinema camera — photoreal skin, fabric and marble on the museum side, genuine heavy impasto oil-paint texture with visible palette-knife brushstrokes inside the canvas, the transformation happening exactly at the painted surface, no CGI plastic look, no cartoon styling, no AI smoothness."
  ],
  [
    "nb3-229",
    "Whipping Crimson Veil & Stark Wall Shadow",
    0,
    "nb3-229.webp",
    1.0,
    "A figure stands against a flat wall printed with a vibrant blue sky and white clouds, holding a sheer red fabric that billows horizontally in the wind. The person wears a floor-length black dress and strappy sandals, their face obscured by the whipping cloth. They are positioned on rough grey asphalt bordered by a white metal baseboard. Hard, direct sunlight casts a sharp, distinct shadow of the figure and the flying fabric directly onto the sky mural, creating a surreal juxtaposition between the artificial backdrop with its subtle horizontal panel seams and the dynamic subject. The composition features stark color contrasts of vivid red, deep black, and bright sky blue captured in bright daylight."
  ],
  [
    "nb3-166",
    "Raised Signal Flare & Crimson Smoke Plume",
    0,
    "nb3-166.webp",
    1.5,
    "A figure viewed from behind raises a brightly burning flare, releasing a massive plume of glowing red smoke that fills the upper frame. The subject wears a dark, textured jacket bathed in intense crimson light. A shallow depth of field blurs the dark background, where another raised arm holds a second flare amidst a silhouetted crowd. The gritty night photograph features high-contrast cinematic lighting and heavy atmospheric haze."
  ],
  [
    "nb3-180",
    "Thunderbolt Lighthouse Rowing Boat",
    0,
    "nb3-180.webp",
    2.3864,
    "Storm is strong,there Is a thunderbolt , rain is lashing down. Lighthouse is flashing strong light, and a man in rowing boat rows past"
  ],
  [
    "nb3-066",
    "Low-Angle Fire Escape Avant-Garde Trench Portrait",
    2,
    "nb3-066.webp",
    1.791,
    "A dramatic low-angle cinematic portrait of a young East Asian woman standing on a rusted iron fire escape at night. She wears a voluminous avant-garde trench coat with sharp geometric lapels and gleaming brass buckles, gazing resolutely upward. The scene features deep emerald green ambient lighting and a harsh amber directional beam casting stark shadows across her cheekbones. Dangling industrial cables and rain-streaked concrete walls frame the background. Shot on 35mm film with a wide-angle lens, the composition emphasizes her authoritative silhouette against the gritty urban environment."
  ],
  [
    "nb3-121",
    "Monolithic Staircase Under Glowing Circular Oculus",
    3,
    "nb3-121.webp",
    0.667,
    "dark monolithic staircase rising from rippled water toward a glowing circular oculus, massive ribbed dome chamber, top-down ethereal blue lighting, deep shadows, surreal brutalist architecture"
  ],
  [
    "nb3-111",
    "Snowy Cliff Lighthouse Chiaroscuro Bird's-Eye",
    3,
    "nb3-111.webp",
    1.0,
    "A lighthouse positioned on the edge of a snowy cliff, captured from a stark, high-angle bird's-eye perspective. The tall architectural structure casts a dense, intensely dark, and dramatically elongated horizontal shadow that stretches across the minimalist terrain. Harsh, highly directional sunlight slices across the landscape, dividing the environment into broad, geometric bands of brilliant illumination and obscuring pitch-black darkness. The color palette is driven by extreme cinematic contrast, rendering the heavily shadowed expanses of snow in deep, moody teal and cyan tones, while the direct light hitting the lighthouse and the cliff's precipice glows with a stark, vibrant golden-yellow and amber intensity. The composition exhibits a distinct 35mm photographic film aesthetic, defined by noticeable film grain, a starkly isolated atmosphere, precise geometric framing, and profound chiaroscuro lighting effects."
  ],
  [
    "nb3-123",
    "Brutalist Concrete Hall Opening to Mossy Gorge",
    3,
    "nb3-123.webp",
    0.8054,
    "A monumental brutalist concrete hall opens directly into a lush, fog-filled valley. A perfectly still, dark pool of water in the foreground mirrors the symmetrical architecture. Wide steps lead to a small central stone block. The imposing grey interior walls feature heavy vertical pillars and thin white strip lights. Beyond the dark structural framing, a steep rocky gorge is densely blanketed in vibrant green moss and foliage. Ethereal, diffused white light pours through thick mist, contrasting the rigid, shadowed geometry of the corridor with the brightly lit organic wilderness."
  ],
  [
    "nb3-106",
    "Cantilevered Desert Brutalist Residence",
    3,
    "nb3-106.webp",
    0.667,
    "cantilevered brutalist architecture, textured dark cladding, large glass window, minimalist interior, hazy desert landscape, soft diffused light, muted tones"
  ],
  [
    "nb3-048",
    "Silver Open-Wheel Race Car on Coastal Road",
    1,
    "nb3-048.webp",
    0.558,
    "Vintage silver open-wheel race car speeding on a coastal road, strong motion blur, foreground tree trunk with autumn leaves, driver in classic gear, wet asphalt reflection, rustic stone wall, golden grass, sandy beach with dark rocks, calm blue ocean, distant red and white striped lighthouse on a grassy bluff, bright daylight, partly cloudy sky, cinematic wide panoramic view"
  ],
  [
    "nb3-110",
    "Curved White Architectural Concrete Wall & Cliff",
    3,
    "nb3-110.webp",
    1.0,
    "A sweeping, curved white architectural concrete wall stretches across a grassy landscape beneath a pristine deep blue sky. The smooth minimalist structure features a uniform grid of circular tie-holes and a sharp rectangular recessed opening on the right. To the left, this clean geometry abruptly intersects a rugged, excavated rock cliff face. In the foreground, a low, straight concrete beam cuts diagonally across a patchy green lawn. Bright daylight casts crisp geometric shadows, emphasizing the stark contrast between the sleek modern forms and the rough organic earth."
  ],
  [
    "nb3-044",
    "Yellow Vintage Coupe on Sun-Drenched Coastal Highway",
    1,
    "nb3-044.webp",
    1.0,
    "bright yellow vintage sports coupe speeding alongside a silver semi-truck and chrome tanker trailer, sun-drenched coastal highway, 35mm cinematic tracking shot, heavy motion blur on asphalt, blurred ocean background, 1970s film aesthetic"
  ],
  [
    "nb3-238",
    "Heavy Welder & Golden-Orange Spark Shower",
    0,
    "nb3-238.webp",
    0.558,
    "A person in protective heavy gear welding a thick metal joint, sending a vibrant shower of bright, blooming sparks into a deeply shadowed, high-contrast environment. The welder, wearing a textured dark helmet and thick leather gloves, holds a torch directly against the metal surface. A concentrated burst of golden-orange sparks erupts from the contact point, scattering outward across the frame. Each flying spark registers as a sharp, glowing specular highlight with a soft, cinematic light bloom. The surrounding workspace falls away into deep, heavy shadows characterized by dark, cool blue and black undertones. A harsh, sharply defined beam of intense, warm amber light cuts through the darkness, brightly illuminating the smoke, the textured metal, and the welder's hands. The composition utilizes a shallow depth of field, keeping the intense sparks and the immediate weld in focus while the foreground and background blur into soft obscurity. The rendering features dramatic chiaroscuro lighting, subtle analog film grain, prominent starburst lens flares on the brightest points of ignition, and an atmospheric haze that diffuses the blinding golden light against the heavy surrounding blackness."
  ],
  [
    "nb3-242",
    "Noir Street Silhouette & Diagonal Light Beam",
    0,
    "nb3-242.webp",
    0.558,
    "high-angle shot of a silhouetted figure standing beside a dark blurred car, striking diagonal beam of bright light slicing across a shadowy street, long stark shadow cast by the figure onto the illuminated asphalt, deep enveloping shadows at the frame edges, soft focus, dramatic chiaroscuro lighting, warm sepia-toned monochrome palette, grainy film texture, minimalist cinematic composition, film noir aesthetic"
  ],
  [
    "nb3-232",
    "Golden Hour Brutalist Cylinder & Triangular Void",
    0,
    "nb3-232.webp",
    0.558,
    "monumental Brutalist concrete building, massive cylindrical and flat facades, prominent triangular void, recessed multi-story windows, warm golden hour sunlight on gray concrete, deep geometric shadows, reddish-brown brick walkway, tiny human figure emphasizing immense scale, calm dark water foreground reflecting the structure, strict geometric composition, architectural photography"
  ],
  [
    "nb3-168",
    "Temple Pond Elephant Looming Reflection",
    0,
    "nb3-168.webp",
    0.5625,
    "An extraordinary luxury fashion editorial photographed at an ancient Kerala temple pond.\n\nA female couture model stands barefoot on the stone steps of a vast still pond wearing an ethereal pale-gold silk saree, elaborate but refined Kerala gold jewellery and sculptural draping.\n\nBehind her, an enormous Asian elephant stands partially submerged in the shallow water, its body reflected almost perfectly in the dark green surface.\n\nThe elephant is not a prop — it is a monumental second character in the composition.\n\nThe model looks directly toward the camera while the elephant looks slightly away, creating a mysterious tension between human and animal.\n\nAncient laterite steps, moss-covered stone, dense tropical foliage, enormous coconut palms reflected in the water, morning mist.\n\nThe composition is symmetrical and almost dreamlike, with the model occupying one vertical axis and the elephant another.\n\nDeep emerald green, antique gold, wet stone, pale ivory and skin tones.\n\nFine-art fashion photography, cinematic medium-format photograph, 80mm lens, extremely realistic water reflections, physically accurate elephant skin, delicate fabric transparency, natural skin pores, subtle film grain, sophisticated luxury editorial, surreal but believable, photorealistic."
  ],
  [
    "nb3-117",
    "Translucent Frosted Obelisk & Dark Reflective Pool",
    3,
    "nb3-117.webp",
    0.558,
    "A towering, faceted obelisk constructed of translucent frosted material over a geometric framework stands centrally in a desolate, rocky landscape. A simple rectangular doorway marks the base of the pale, glowing structure. In the foreground, a still pool of dark water surrounded by jagged rocks reflects the ethereal monument. Sparse, dark shrubs cling to the rugged terrain near the structure's base. Distant mountain ranges are silhouetted against a dense, hazy amber sky. The scene is bathed in a warm, diffused golden and sepia light, creating a surreal, cinematic atmosphere with thick atmospheric fog partially obscuring the distant peaks and casting a soft glow on the architectural form."
  ],
  [
    "nb3-234",
    "Violent Pyre Flames & Slow-Motion Sparks",
    0,
    "nb3-234.webp",
    1.791,
    "extreme close up of burning funeral pyre, wood cracking, flames moving violently, sparks flying in slow motion, deep shadows, cinematic lighting, high detail,"
  ],
  [
    "nb3-248",
    "Low-Angle Backlit Coat Silhouette With Light Rays",
    0,
    "nb3-248.webp",
    0.558,
    "silhouette of a figure in a heavy coat, arms raised high with open hands and splayed fingers, extreme backlight creating a dark outline, intense glowing light source directly behind the torso, volumetric light rays piercing through thick atmospheric fog, indistinct textured surface in the dark upper background, cinematic photography, dramatic chiaroscuro, low camera angle, mysterious moody atmosphere, soft light bloom, filmic texture"
  ],
  [
    "nb3-256",
    "Pyrotechnic White Flares & Chaotic Ember Trails",
    0,
    "nb3-256.webp",
    0.8054,
    "Brilliant white flares and fiery orange sparks erupt from dark cylindrical rods against a pitch-black background. The glowing embers shoot outwards in chaotic, motion-blurred trails of vibrant light. Soft smoke mingles with the intense ignition points, faintly illuminating rust-colored vertical structures receding into deep shadows. The macro composition utilizes high-contrast cinematic lighting to capture the explosive, dynamic energy of the flying pyrotechnics."
  ],
  [
    "nb3-131",
    "Analog Film Golden-Hour Laundromat",
    3,
    "nb3-131.webp",
    0.558,
    "Warm golden sunlight floods a laundromat interior, casting long geometric shadows from yellow and orange plastic chairs onto a reddish floor. A row of gleaming metallic silver washing machines lines the right wall beneath a drop ceiling, captured with a nostalgic analog film aesthetic."
  ],
  [
    "nb3-160",
    "Excavated Stone Gorge & Tiny Staircase Figure",
    0,
    "nb3-160.webp",
    0.558,
    "A towering excavated stone gorge dominates a tiny solitary figure descending a lower staircase, emphasizing gargantuan scale. Immense earth-toned rock walls display stepped horizontal tooling marks intersected by dark vertical water streaks. A massive raw concrete beam bridges the high chasm. Wide-angle architectural photography uses diffused natural light to capture the brutalist intersection of engineered geometry and rugged geology."
  ],
  [
    "nb3-040",
    "Flash-Lit Couple Walking Under Red Traffic Signal",
    1,
    "nb3-040.webp",
    0.667,
    "Young Asian man and woman walking along a dark city street at night in profile, candid analog street photography, harsh direct flash, noticeable motion blur with horizontal light trails, man on the left wearing a white collared shirt and black backpack straps, woman on the right in dark clothing, glowing red traffic signal illuminating the background, dark out-of-focus buildings, distant warm streetlights, cinematic urban atmosphere, shallow depth of field, heavy film grain"
  ],
  [
    "nb3-135",
    "Slatted Timber Table & Geometric Zig-Zag Chairs",
    3,
    "nb3-135.webp",
    0.8054,
    "minimalist dining interior, slatted wooden table, geometric zig-zag chairs, large dark abstract canvas on beige plaster wall, ribbed pendant lamp, concrete pedestal with clay vessel, tall narrow windows, sharp diagonal sunlight casting long shadows, warm earthy tones, architectural photography"
  ],
  [
    "nb3-224",
    "Tilted High-Angle Silhouette on Crimson Staircase",
    0,
    "nb3-224.webp",
    0.667,
    "A high-angle, severely tilted shot of a silhouetted figure with voluminous curly hair descending a winding staircase. The curved stairs feature a vivid red carpet runner and wooden handrail against cream walls. A bright rectangular window with opaque glass panels casts stark backlight, cloaking the figure in deep shadow. Shot with a gritty film texture and high-contrast dramatic lighting."
  ],
  [
    "nb3-018",
    "Volcanic Fissure Floating Basalt Reader",
    1,
    "nb3-018.webp",
    1.7797,
    "A sweeping ultra-wide aerial drone shot captures a dramatic volcanic valley featuring a central, fiery stream of molten lava with four floating, dark basalt volcanic rocks suspended above the glowing fissure. At the center of the scene, a young woman, who is at least 20 years old, in a flowing white dress—its fabric opaque and soft, delicately billowing with motion—effortlessly steps between two central floating rocks while lowering her gaze to read an open book. The valley walls are jagged, weathered, and carbon-black, displaying flecks of glowing orange where the lava reflects off rough, obsidian-coated stone. Volcanic fumes and haze waft above the glowing stream, creating soft, diffuse atmospheric dispersion and subtle volumetric light rays as late-afternoon sunlight filters in from the opposite side of the valley. The dominant colors are intense lava orange, deep obsidian black, and muted grays, with the woman’s pure white dress and pale book pages creating a striking contrast. The composition features strong leading lines and dynamic placement of the floating rocks through the center of the frame, captured from a visually arresting high, top-down perspective with deep focus and classic Kodak Vision 350D film grain. The image exhibits wide dynamic range, subtle color grading, and the dreamy, textured artifacting typical of a cinematic film grab, imparting a sense of mystery, adventure, and delicate composure in an overwhelmingly powerful natural setting."
  ],
  [
    "nb3-004",
    "Square-Wheel Unicycle Jewel Thief Deadpan Cinema Still",
    1,
    "nb3-004.webp",
    1.7797,
    "A meticulously lit, 16:9 aspect ratio, photorealistic cinematic still captures a side-on, low-angle shot taken from knee-level with a 35mm lens, featuring an adult jewel thief attempting a daring escape on a full-sized unicycle equipped with an enormous square black rubber wheel. The scene unfolds on the pavement outside a recently robbed jewelry shop, indicated by shattered glass and scattered shop sign text partially reading 'FINE JEWELRY.' The thief is dressed in a matte charcoal-grey suit and a solid black balaclava. At right, a police officer in a navy uniform and peaked cap stands casually, takeaway coffee cup in hand, glancing down at the unicycle wheel with detached curiosity. Framed according to the rule of thirds, yielding a believable filmic digital look with excellent shadow detail."
  ],
  [
    "nb3-052",
    "Golden-Lit Rain-Slicked Six-Pane Window",
    1,
    "nb3-052.webp",
    1.0,
    "A close-up of a window with six panes heavily slicked with glossy, refractive raindrops, looking out onto a heavily blurred, soft-focus view of buildings standing across a street. The scene is defined by a high-end cinematic 35mm editorial photography aesthetic with rich analog film grain and a highly tactile, wet visual texture. Hard, directional warm golden lighting strikes the sharply focused water droplets, transforming them into highly specular, gleaming amber and bronze focal points. The intense illumination casts deep, impenetrable black shadows along the structural grids of the window muntins, establishing a dramatic, high-contrast chiaroscuro effect. A very shallow depth of field throws the exterior city environment into an indistinct wash of warm-toned shapes and soft optical distortion, emphasizing the slick, humid surface of the glass in the foreground."
  ],
  [
    "nb3-128",
    "Golden Hour Japanese Tatami Study",
    3,
    "nb3-128.webp",
    1.0,
    "A tranquil Japanese-inspired interior bathed in golden hour sunlight, with dappled foliage shadows cast across a white plaster wall and woven tatami mats. A round ribbed paper pendant lamp hangs beside a translucent shoji screen. Below, a low built-in wooden desk holds an open book and a silver desk lamp, with two square floor cushions resting on the dark wood floor. A small floating shelf displays dark ceramic vessels beneath a wood-paneled grid ceiling, creating a minimalist wabi-sabi aesthetic with a rich, cinematic amber color palette."
  ],
  [
    "nb3-021",
    "Tiny Parlor Doorway to Fantasy Realm",
    1,
    "nb3-021.webp",
    1.7797,
    "Ultra-photorealistic cinematic fantasy film still, vertical 9:16. Inside an elegant Victorian parlor, a curious young blonde girl around 10 years old kneels on a polished wooden floor beside a tiny arched wooden door built into the wall. She wears a pale blue knee-length dress, a white pinafore apron, white stockings, and black Mary Jane shoes. The tiny door is fully open and functions as a physical doorway leading into an impossibly vast fantasy garden world with checkerboard garden paths, giant blooming flowers, sculpted hedges, curling rose vines, whimsical fountains, oversized mushrooms, ornamental trees, and warm golden sunlight spilling out onto the parlor floor. Premium live-action fantasy aesthetic, soft volumetric light, subtle film grain, anamorphic lens, no text, no watermark."
  ],
  [
    "nb3-124",
    "Golden Hour Mid-Century Living Room",
    3,
    "nb3-124.webp",
    1.0,
    "A sunlit mid-century modern living room features a sloped wood-plank ceiling and wide-plank floors illuminated by warm, low-angle golden hour light. Dramatic geometric shadows fall across two wooden lounge chairs with leather sling seats, a thick cream area rug, and a dark brown leather sofa. Large windows framed by sheer white curtains reveal distant trees. A wooden sideboard holds potted plants and small sculptures, while a large dark canvas on the right wall catches a bright rectangle of sunlight. The vintage film aesthetic highlights rich amber tones, natural textures, and high contrast."
  ],
  [
    "nb3-162",
    "Copacabana Mosaic Disintegration",
    0,
    "nb3-162.webp",
    1.7797,
    "Cinematic live-action film still, New Year's Eve night on Copacabana beach promenade, medium shot, a woman in a white dress standing perfectly still with arms raised, her lower body and dress disintegrating into thousands of small black and white mosaic stones, the stones falling and scattering onto the black and white wave pattern sidewalk below and becoming part of it, her upper body still intact, surreal, eerie, beautiful, golden fireworks in the dark sky, soft film grain"
  ],
  [
    "nb3-043",
    "Rainy Lantern Alleyway & Solitary Umbrella Silhouette",
    1,
    "nb3-043.webp",
    1.0,
    "Narrow rainy alley, solitary figure under dark umbrella, large glowing yellow and red lanterns, overhead triangular flags, wet reflective pavement, rising steam, moody cinematic lighting"
  ],
  [
    "nb3-032",
    "Steam-Cleaning a Mountain of Laundry",
    1,
    "nb3-032.webp",
    1.7797,
    "A sweeping, low-angle landscape photograph reveals a gigantic, mountain-sized pile of colorful, disheveled clothing towering over a valley. Below, a lone figure in a yellow raincoat is tiny against the textile peaks, actively using a standard, domestic steam cleaner on a small patch of fabric. Their effort is a drop in the ocean compared to the monumental scale. The lighting is dramatic, with clouds brushing the summit of the laundry, and the texture of every individual thread and garment is hyper-detailed, showcasing the absurd scale."
  ],
  [
    "nb3-198",
    "Shattering Fire Box in Cosmic Void",
    0,
    "nb3-198.webp",
    0.5625,
    "A tiny dark rigid rectangular box in a vast cosmic indigo-black void, but now the golden fire inside has grown so intense that the box is cracking apart from within. Brilliant amber-gold light blasts through every fracture and seam. Dark fragments of the box shatter outward in slow motion, flying into the void. The golden fire that was labeled as anxiety is actually limitless power refusing to be contained any longer. The box cannot hold it. The breakthrough is violent and beautiful. Deep black background, blazing amber-gold fire shattering dark rigid box, explosive contrast, bioluminescent, cinematic 9:16 vertical, ARRI Alexa look, centered explosive composition, visceral triumphant scientific art."
  ],
  [
    "nb3-046",
    "Winding Coastal Bay Road at Late Afternoon",
    1,
    "nb3-046.webp",
    0.558,
    "cinematic wide shot of a winding road descending rolling hills toward a coastal bay, single white car driving along the curving path, weathered fence posts lining the asphalt, dry golden-brown and dark green grass, small cluster of houses near the shoreline, calm blue water dotted with tiny boats, distant rugged peninsula, vast ocean horizon, partly cloudy sky, late afternoon sunlight casting long deep shadows, 35mm film photography, vintage color grading, muted earthy palette, moody atmospheric lighting, deep depth of field, slight film grain"
  ],
  [
    "nb3-016",
    "Breaking the Ice — Dining Table Wall",
    1,
    "nb3-016.webp",
    1.7797,
    "A romantic first date inside an elegant walnut-and-velvet restaurant where a solid 1.4-meter wall of real cracked ice rises directly from the center of the dinner table between a slim Argentine man in an electric-blue vintage blazer and amber glasses and a woman in a burgundy dress. He stands half-risen on the left, seriously chiseling a rough opening through the ice with a small hammer and chisel while she watches with quiet amusement and eye contact through the carved gap. ARRI Alexa 35, 35mm spherical cinema lens, warm candlelight contrasting cold cyan ice refractions, deadpan practical surrealism, no text."
  ],
  [
    "nb3-146",
    "1970s 35mm Glacial Ice Crevasses",
    5,
    "nb3-146.webp",
    0.558,
    "A towering, prominent mound of jagged ice dominates the foreground, captured from an extreme low-angle, worm's-eye perspective looking sharply upward against a flat, muted deep-teal sky. An expansive, looming terrain of deep crevasses and elevated ice ridges fills the rest of the upper frame. In the extreme lower left corner, positioned directly at the camera's ground level, a small pool of liquid water sits at the base of a steep, vertical ice wall, containing several small floating ice chunks. The scene is illuminated by harsh, direct, hard-source sunlight that casts sharp, highly contrasted, deep shadows across the multifaceted ice formations. Rendered in the style of vintage 1970s 35mm cinematic film photography, the composition features prominent film grain, a slightly softened depth of field in the distant peaks, and a distinct color grade characterized by a warm, earthy palette, washing the sunlit ice edges in striking ocher, amber, and mustard-yellow hues that boldly contrast against the dense, cool shadows."
  ],
  [
    "nb3-129",
    "Wabi-Sabi Tea Room with Bamboo Niche",
    3,
    "nb3-129.webp",
    0.558,
    "serene wabi-sabi tea room interior, warm directional sunlight casting long dramatic shadows on a polished concrete floor, low rough-hewn wooden tables set with small ceramic teapots and earthen cups, round linen floor cushions, architectural wall niche featuring a woven bamboo screen, open wooden shelving displaying minimalist pottery, floor-to-ceiling glass windows revealing a lush outdoor garden, earthy color palette of warm browns and terracotta, tranquil architectural photography"
  ],
  [
    "nb3-037",
    "Nocturnal Fog & Neon Reflections on Wet Pavement",
    1,
    "nb3-037.webp",
    1.0,
    "Silhouetted figures walk down a slick urban street enveloped in a thick, greenish-yellow nocturnal fog. Intense, warm orange light spills from tall storefront windows and a prominent overhanging marquee on the right, casting brilliant, elongated reflections across the mirror-like pavement. On the left, a shadowy building facade featuring stacked balconies and cafe tables recedes into the dense haze. The cinematic neo-noir composition highlights stark contrasts between the dark human shapes and the radiant architectural elements."
  ],
  [
    "nb3-012",
    "Suspended Relic Bicycle in Futuristic Atrium",
    1,
    "nb3-012.webp",
    1.7797,
    "Grand cinematic wide shot, 35mm film aesthetic. Suspended by thin, nearly invisible zero-gravity cables in the center of a colossal circular museum atrium, a rusted, mud-splattered 20th-century steel road bicycle with frayed handlebar tape hangs like a priceless Renaissance sculpture. Below, futuristic museum-goers in sleek, gravity-defying attire crane their necks upward in pure amazement at the exposed chain, gears, and rubber tires. Soft, diffused skylight illuminates dust particles in the air, warm nostalgic color palette, emotional and quiet atmosphere."
  ],
  [
    "nb3-035",
    "Time-Frozen Barbershop During Kaiju Attack",
    1,
    "nb3-035.webp",
    1.7797,
    "Spectacular cinematic medium-wide shot inside a partially destroyed neighborhood barbershop during a gigantic monster attack where time has completely stopped, except for the barber and his client who carry on unbothered. The barber stands behind the vintage chair trimming the client's hair with clippers and scissors while the client calmly scrolls his smartphone. Through the shattered storefront and collapsed wall, a colossal reptilian kaiju's towering silhouette and gigantic foot smash the street, surrounded by frozen mid-air concrete chunks, shattered glass, tilted cars, and sunlit dust rays. ARRI Alexa 65, 35mm anamorphic lens, extreme practical-effects photorealism, no text, no watermark."
  ],
  [
    "nb3-024",
    "Dancing Youth Shadow Memories on Wall",
    1,
    "nb3-024.webp",
    1.7797,
    "A cinematic, photorealistic scene inside an old, modest room during late afternoon. On the extreme left foreground, an elderly man with white hair, wearing a dark formal suit, sits alone on a wooden chair beside a sunlit window, holding a walking stick between his hands, gazing quietly toward the opposite wall. On the large empty wall opposite him, two enormous, beautifully defined projected shadow silhouettes are dancing together: a young man in a formal suit (the elderly man's younger self) holding a young woman in a flowing vintage ballroom dress in a graceful ballroom dance position. Both dancers are entirely flat, dark projected shadows on the wall with no physical bodies. Strong directional late-afternoon sunlight enters through the window, warm amber tones, gentle atmospheric haze, wide cinematic 16:9 composition, restrained magical realism."
  ],
  [
    "nb3-152",
    "Wooden Bowl of Figs, Walnuts & Linen Still Life",
    5,
    "nb3-152.webp",
    1.0,
    "A chiaroscuro still life features a wooden bowl on crumpled white cloth, holding purple and green figs, walnuts, and a pale cheese wedge. A vibrant sliced fig and shelled walnut rest in the foreground near draped reddish fabric, all contrasting sharply against a stark black background."
  ],
  [
    "nb3-034",
    "1950s Technicolor Burning Cliff City",
    1,
    "nb3-034.webp",
    1.7797,
    "Wide establishing plate of a cliff city seen from a ridge at night, deep 1950s Technicolor dark fantasy — the city built into the cliff face in three receding planes, tiers of stone towers and bridges crowded to the lip of a chasm, smoke rising in dense columns that flatten against a low ceiling of cloud. Fire moves through the lower tiers as a slow tide of orange, lighting the undersides of bridges, while the upper city stands untouched and dark, its windows cold. Crows wheel in the smoke, ash falls thick, the chasm below is filled with mist catching the fire in a dull copper reflection. Shot on real 35mm film, Technicolor three-strip dye transfer, 1950s Eastmancolor grain, lifted storybook lighting, clean environment plate, no text, no logo."
  ],
  [
    "nb3-147",
    "Oyster Mushroom Cluster on Charcoal Slate",
    5,
    "nb3-147.webp",
    0.8054,
    "A top-down macro photograph of an oyster mushroom cluster on a dark, textured charcoal slate surface. The organic arrangement features overlapping, fan-shaped caps in earthy gradients of taupe, beige, and deep umber. Soft, directional lighting strikes the central prominent cap, highlighting its smooth, velvety texture and curling edges that reveal pale, delicate gills. Deep, dramatic shadows emphasize the tiered, sculptural structure of the fungi, creating a striking chiaroscuro effect within a moody, minimalist composition."
  ],
  [
    "nb3-045",
    "Black Convertible Sports Car at Twilight Hills",
    1,
    "nb3-045.webp",
    0.558,
    "vintage black convertible sports car speeding on asphalt, glowing rounded headlights, twilight, dark rolling hills, dry grass, cinematic low angle tracking shot, anamorphic, film grain, motion blur"
  ],
  [
    "nb3-001",
    "Natural History Museum Guard Reading to T-Rex Skeleton",
    1,
    "nb3-001.webp",
    1.7797,
    "A medium-wide cinematic frame captures the marble hall of a natural history museum at night, illuminated by diffuse, angled moonlight streaming in from a glass skylight above. In the foreground, an elderly night guard dressed in a neat navy uniform sits on a small wooden stool, reading from a children's picture book with brightly colored pages. A towering, braided fossilized T-Rex skeleton, rendered in meticulous detail, has bent its neck so the massive skull hovers at the guard's side, the eye socket nearly level with the open book as if listening. A warm pool of light from the guard's small desk lamp pools beneath him, highlighting the worn texture of a thermos and a folded blanket resting beside the stool. Shot on 35mm film with an anamorphic lens, gentle film grain, emphasized bokeh, and subtle horizontal lens flaring for a dreamy cinematic mood."
  ],
  [
    "nb3-025",
    "Salt-Flat Hovering Chrome Sphere & Rider",
    1,
    "nb3-025.webp",
    1.7797,
    "Low-angle cinematic close-up just inches above the reflective wet salt flat, 50mm lens, shallow depth of field. The rider in the white suit kneels beside the hovering chrome sphere as intricate concentric rings of golden light ripple outward across the mirror-like ground beneath it, casting warm metallic reflections across the rider's open helmet visor against the deep twilight horizon. Crisp water-ripple reflections, high-contrast gold and deep indigo, cinematic photography, fine film grain, no watermarks, no corner text."
  ],
  [
    "nb3-150",
    "Translucent Golden Grapes & Russet Pear Still Life",
    5,
    "nb3-150.webp",
    0.558,
    "A dramatic chiaroscuro still life resting on a weathered dark wooden surface against a mottled slate-blue background. A clear cylindrical glass on the right holds a brittle branch clustered with dry, curled, golden-brown leaves. Beside the glass, a heavy bunch of plump, translucent yellow grapes catches a strong, warm directional light from the upper left, causing the fruit to glow. To the far left sits a single round, russet pear. A few loose grapes and leaf fragments scatter across the deep shadows of the foreground. The theatrical lighting creates high contrast, emphasizing the varied textures of the smooth glass, the taut skins of the organic fruit, and the painterly background while plunging the edges into deep, moody shadow."
  ],
  [
    "nb3-023",
    "Sahara Desert Sunset Inside Open Wallet",
    1,
    "nb3-023.webp",
    1.7797,
    "Overhead top-down cinematic shot from directly above and slightly behind a young man with short dark curly hair sitting on a worn wooden stool in a dark bare room, faded charcoal t-shirt, dark jeans. He holds a small, real, worn brown leather bifold wallet open above his lap, pocket-sized, no wider than his palm, pulling the halves apart with his thumbs. The wallet is a portal, not a photo: looking down into it we see real deep space inside, an endless Sahara desert at sunset far below, dunes rolling away to a distant horizon, the low sun blazing. Hot wind blows out of the wallet: fine golden sand spills over the leather edges and drifts down onto his jeans and the floor, glowing in the light. Strong warm orange light beams up out of the wallet, lighting his fingers, forearms, the tips of his curly hair and his shoulders. The room around him is cold and dark: cracked concrete floor, a rustic wooden table top left with a chipped white enamel mug and a grey knitted blanket, a bookshelf top right, a fringed woven rug on the right. Teal shadows and amber glow, high contrast, photorealistic, cinematic still, deadpan humor about being broke."
  ],
  [
    "nb3-259",
    "Four Micro-Silhouettes Framed in Crimson Vignette",
    0,
    "nb3-259.webp",
    1.0,
    "Four minuscule people in profile arranged in a horizontal row, appearing as razor-sharp, pitch-black silhouettes situated in the exact center of the composition. They are enveloped by a striking monochromatic palette of intense, glowing crimson red and deep, absolute black. A massive, heavily blurred, out-of-focus dark red form dominates the immediate foreground, its soft, amorphous edges creating a natural, glowing vignette that frames the tiny central figures. The scene exhibits an extreme depth of field and forced macro perspective, heavily contrasting the crisp micro-silhouettes against the expansive, soft-focus atmospheric glow. The lighting consists of a concentrated, soft red luminance in the center that smoothly gradients into pure, opaque black shadows toward the outer edges of the frame. A fine, textured film grain permeates the smooth color gradients, enhancing the moody, cinematic chiaroscuro effect."
  ],
  [
    "nb3-247",
    "Brick Forge Hearth & Incandescent Ember Shower",
    0,
    "nb3-247.webp",
    0.558,
    "A brilliant shower of bright orange sparks erupts from a glowing bed of white-hot embers inside a dark brick forge. Jagged pieces of fuel transition from blinding yellow-white to deep red at the luminous center. Hundreds of incandescent sparks shoot upward in chaotic trajectories against the stark darkness. The fire is confined within rough, unevenly stacked rectangular blocks, their textured inner edges catching the fiery glow. Captured with a shallow depth of field, the background fades into a shadowed, blurred stone wall. The high-contrast, low-key lighting relies entirely on the practical illumination of the hearth, emphasizing the vivid warm tones. A fast shutter speed perfectly freezes the explosive motion of the airborne embers."
  ],
  [
    "nb3-063",
    "Medina Street Turquoise Chair Espresso",
    2,
    "nb3-063.webp",
    0.5661,
    "Low-angle cinematic wide shot of a charismatic rugged young Arab man sitting confidently on a cheap turquoise plastic chair in the middle of a dusty old medina street, one leg crossed over the other, wearing a dark burgundy shirt and loose black trousers, head tilted backward, holding a small white coffee cup, another man in ordinary black street clothes standing on a wooden chair behind him, weathered sandstone buildings, tangled wires, scattered old furniture, bright dusty daylight, surreal spontaneous neighborhood atmosphere, asymmetric composition, imperfect candid framing, gritty 35mm analog film, faded earthy colors, heavy grain, raw Middle Eastern crime drama"
  ],
  [
    "nb3-237",
    "Red-Lit Motion-Blur Balaclava Portrait",
    0,
    "nb3-237.webp",
    0.75,
    "SHOT:  • Composition: Centered portrait, slight motion blur  • Camera Settings: Low light, wide aperture, slow shutter speed  • Film Grain: Moderate grain  LENS EFFECTS:  • Optics: Slight distortion from motion blur  • Artifacts: Light streaks  • Depth of Field: Shallow  SUBJECT:  • Description: Young adult Latino / Hispanic male, average body type, wearing face covering obscures most facial features  • Wardrobe: Black hooded sweatshirt, high black face mask or balaclava  • Grooming: Not visible due to mask and blur  SCENE:  • Location: Indoor studio or room with solid red background  • Time of Day: Indeterminate, artificial lighting  • Environment: Minimalistic, moody red backdrop  VISUAL DETAILS:  • Action: Subject head slightly turned, blurred movement effect  • Props: None  • Physics: Motion blur and light diffusion  CINEMATOGRAPHY:  • Lighting: High contrast red lighting from front/side  • Tone: Dark, intense, surreal  • Color Palette: Dominant red and black with subtle highlights  TEXT ELEMENTS:  • Visible Text: None  • Typography: None  • Placement: None  STYLE:  • Visual Aesthetic: Moody, abstract, streetwear-inspired, urban art style"
  ],
  [
    "nb3-205",
    "Crimson Shrouded Figure Against Cobalt Sky",
    0,
    "nb3-205.webp",
    0.558,
    "human figure completely shrouded in vivid crimson fabric, standing on cracked gray rocky terrain, deep blue sky with a single white cloud, fabric pulled taut over the head and torso, loose draped folds gathering near the rough stone ground, sparse dry vegetation, bright natural sunlight casting strong shadows in the cloth creases, surrealist fine art photography, low camera angle, stark color contrast between saturated red and cool blue"
  ],
  [
    "nb3-250",
    "Voluminous Dark Coat & Glowing Crimson Halo Trails",
    0,
    "nb3-250.webp",
    0.558,
    "A low-angle portrait of a woman in a voluminous dark coat silhouetted against a glowing red and orange gradient. Her face tilts back, framed by an ethereal light halo. Sweeping golden motion-blurred light trails arc across the right side, contrasting with the heavy film grain and moody, high-contrast atmospheric shadows."
  ],
  [
    "nb3-233",
    "Vertigo Top-Down Stairwell in Fire-Orange & Cyan Smoke",
    0,
    "nb3-233.webp",
    0.8054,
    "A top-down perspective of a descending staircase featuring the dark silhouette of a person's torso and arm positioned near the handrail, immersed in a highly saturated, dual-tone atmospheric lighting environment. A blinding, fiery orange and deep red light source radiates intensely from the lower steps, blasting upward through thick volumetric fog to create a glowing light bloom. The ambient space in the upper portion of the frame is enveloped in deep, cool cyan and teal mist, forming an extreme color contrast with the warm light below. The intense directional backlighting throws the partial human figure into pitch-black shadow while carving sharp, glowing specular highlights along the edges of the railing and the lips of the stair treads. Heavy, dense smoke completely fills the stairwell, diffusing the brilliant colored lights into smooth gradients and establishing a stark chiaroscuro. The geometric lines of the staircase frame the glowing vapor and the dark human silhouette, captured with high-contrast cinematic photography techniques, extreme color saturation, soft atmospheric diffusion, and deep black shadows."
  ],
  [
    "nb3-149",
    "Tiered Mahogany Mushrooms Macro",
    5,
    "nb3-149.webp",
    0.8054,
    "A macro photograph of tiered brown mushrooms against a pitch-black background. Three undulating caps stack vertically, their smooth tops gleaming with a glossy sheen. Beneath each cap, intricate, tightly packed amber gills fan outward in delicate parallel lines. Directional side lighting accentuates the organic curves, highlighting rich mahogany hues and the striking contrast between the slick upper surfaces and deeply shadowed ribbed undersides."
  ],
  [
    "nb3-070",
    "Crimson Trench Coat & Carved Wooden Globe Street Editorial",
    2,
    "nb3-070.webp",
    0.8054,
    "A tall Black woman with a shaved head in a crimson trench coat pushes a massive carved wooden globe across a sunny urban crosswalk. White brick buildings, parked cars, and scattered confetti frame this crisp editorial street scene."
  ],
  [
    "nb3-227",
    "Pitch-Black Lantern Silhouettes & Crimson Streak",
    0,
    "nb3-227.webp",
    1.0,
    "Solid pitch-black silhouettes of hanging lanterns suspended over a street stand in extreme contrast against a vast, monochromatic crimson red background. A blinding, pure white, blown-out streak of glowing light flares intensely from the lantern shapes, piercing the heavy red atmosphere with a stark, directional luminosity. The surrounding street scene is abstracted into a massive expanse of deep, heavily saturated red, defined by subtle, sweeping gradient shifts and a strong diagonal division of tone that creates immense negative space. Extreme high contrast reduces all forms to stark graphic shapes, while a heavy, gritty film grain texture washes over the entire composition, lending a raw, surreal, and highly stylized analog aesthetic to the minimalist environment."
  ],
  [
    "nb3-239",
    "Crimson Duotone Silhouette Behind Horizontal Blinds",
    0,
    "nb3-239.webp",
    0.667,
    "A heavily shadowed silhouette of a man wearing a collared shirt and jacket stands directly in front of closed horizontal blinds. The composition is rendered in an extreme, high-contrast duotone palette consisting entirely of vivid crimson red and deep pitch black. The dark figure appears as a hazy, indistinct shape against the glowing, saturated red background of the window covering. A dense, coarse film grain overlays the entire image, creating a harsh, lo-fi texture. The outlines of the man and the geometric slats of the blinds feature a blurred, smudged quality, with the red and black hues bleeding together in a soft-focus, airbrushed effect."
  ],
  [
    "nb3-067",
    "Structural Ochre Trench & Burnt Orange Editorial",
    2,
    "nb3-067.webp",
    1.0,
    "Black male model, structural ochre trench coat with wide belt and voluminous sleeves, serious expression, solid burnt orange background, symmetrical silhouetted bare branches forming ethereal wings behind him, moody high-fashion editorial lighting"
  ],
  [
    "nb3-230",
    "Couple Silhouetted on Beams Against Blinding Crimson Fog",
    0,
    "nb3-230.webp",
    1.0,
    "A man and a woman standing on thick wooden beams, rendered as stark black silhouettes against a blindingly luminous, saturated backdrop of pure crimson and fiery orange light. Heavy volumetric fog floods the environment, scattering the intense directional backlight to create a thick, glowing atmospheric haze. The heavy structural wooden beams plunge into deep shadow, their rough edges delineated by sharp rims of vibrant orange light. Long, harsh black shadows stretch forward from the couple along the top planes of the wood. The composition is defined by an extreme high-contrast color palette of deep black and vivid red-orange, featuring a cinematic lens treatment with soft atmospheric depth of field, heavy analog film grain, and intense blooming halation radiating through the dense, colorful mist."
  ],
  [
    "nb3-064",
    "Crimson Drapery & Oversized Beige Trench Editorial",
    2,
    "nb3-064.webp",
    0.8054,
    "A dark-skinned model stands against a draped deep crimson fabric backdrop, wearing a dramatically oversized beige trench coat. Bold accents include red leather gloves, a vibrant red necktie, and a patterned red-and-black beret. He poses with legs apart in dark strappy sandals, head tilted upward. High-fashion studio lighting casts soft shadows, contrasting the beige outerwear with the saturated crimson environment."
  ],
  [
    "nb3-069",
    "Sculptural Oversized Orange Architectural Hood",
    2,
    "nb3-069.webp",
    0.558,
    "Avant-garde fashion photography, figure wearing a sculptural oversized bright orange hooded garment, stiff architectural hood obscuring upper face, hand on hip, blue nail polish, voluminous glossy fabric, smooth gradient blue background, dramatic studio lighting"
  ],
  [
    "nb3-051",
    "Cross-Processed Pool Slide Reflection at Dusk",
    1,
    "nb3-051.webp",
    1.0,
    "Pool slide silhouette reflecting in calm teal water, curved metal handrails and ladder, perfect mirror reflection on smooth surface, low concrete pool edge in foreground, distant wooden playground tower silhouette on horizon, pale golden yellow to light blue gradient sky, setting sun behind structures, vintage photography style, cross-processed color palette, serene atmosphere, symmetrical composition"
  ],
  [
    "nb3-236",
    "Expressionist Fedora Silhouette & Green Alley Shadow",
    0,
    "nb3-236.webp",
    0.558,
    "A silhouette of a figure wearing a fedora and a trench coat stands in a dark, atmospheric alleyway illuminated by a stark, unnatural green light. The figure faces right, their features entirely obscured in deep shadow, standing before a pale wall punctuated by dark, arched doorways. A prominent shadow of a large, spiked object, resembling an oversized star or mace, is cast sharply onto the pale wall behind the figure. To the left, a candelabra is mounted on the wall. The scene has a grainy, cinematic texture, employing extreme high-contrast lighting reminiscent of German Expressionist cinema, creating a mysterious and ominous mood."
  ],
  [
    "nb3-019",
    "Tuxedo on Burning Velvet Sofa in Field",
    1,
    "nb3-019.webp",
    1.3333,
    "A straight-on wide shot features a young Black man, likely in his early 20s, with striking, chiseled features and a clean-shaven appearance, sitting alone on the right side of a slightly weathered cream velvet plush two-seater sofa placed in the middle of a sprawling, overgrown green field. He is dressed formally in a solid black tuxedo with a sharp white dress shirt and bow tie, his posture inward and contemplative, arms crossed tightly, with his gaze directed downward. On the left seat cushion, a patch of uncontrolled fire, with orange and yellow flames, burns vividly, its heat and energy providing a sharp contrast to the calm demeanor of the young man and the tranquil surroundings. The field is filled with sporadic patches of tiny yellow flowers and bordered in the distance by a wire fence, low scrub, and a tree-dotted hill that rises up, shrouded in a heavy, green haze. The overcast sky produces soft, diffuse daylight with no harsh shadows or pronounced highlights. The primary colors are muted green, dull cream, subtle yellow, and the stark black of the young man's suit, with the bright orange fire acting as a visual accent and focal point. The lens produces a moderate depth of field: the sofa and subject are fully in focus while the background is gently blurred, captured in the style of a high-resolution, contemporary fashion editorial photograph, suggesting themes of isolation, existential tension, and surrealism, resulting in an atmosphere that is both dreamlike and melancholic."
  ],
  [
    "nb3-039",
    "Nighttime Train Tracks & Streetlamp Optical Flare",
    1,
    "nb3-039.webp",
    0.558,
    "blurred silhouette profile in right foreground, train tracks crossing midground, brightly lit outdoor kiosk at night, intense glowing streetlamp lens flare, moody blue-green sky, heavy film grain, cinematic night photography"
  ],
  [
    "nb3-171",
    "Dawn Mist Elephant Procession",
    0,
    "nb3-171.webp",
    0.5625,
    "A monumental surreal fashion photograph portraying an original fictional goddess of elephants from a mythical Keralam.\n\nA breathtaking South Indian woman stands in the middle of an enormous emerald paddy field at dawn.\n\nShe wears an extraordinary ivory couture saree with hundreds of tiny antique-gold embellishments and monumental layered Kerala gold jewellery.\n\nHer long black hair flows freely, decorated with jasmine.\n\nAround her stand five magnificent Asian elephants, arranged naturally at different distances, creating a majestic procession disappearing into morning mist.\n\nThe goddess stands completely still at the centre of the composition.\n\nThe elephants surround her like ancient guardians.\n\nOne elephant dominates the foreground, partially cropped by the frame, creating enormous depth and scale.\n\nFar behind them, coconut palms rise through the mist.\n\nThe composition feels like a rediscovered myth painted by an Old Master and photographed with a modern medium-format camera.\n\nNo circus aesthetic. No excessive elephant decoration. No tourist imagery.\n\nSacred, majestic, feminine, mysterious, luxurious.\n\nDeep emerald, ivory, antique gold and warm skin palette. Atmospheric dawn light, realistic elephant anatomy, realistic skin, exquisite couture, physically accurate fabric, cinematic depth, subtle analog film grain, international luxury fashion campaign, photorealistic."
  ],
  [
    "nb3-042",
    "Foggy Parked Car Silhouette & Lit Apartment Window",
    1,
    "nb3-042.webp",
    0.558,
    "dark parked car silhouette at night, heavy atmospheric fog, extreme film grain, underexposed lo-fi photography, warm lit building window in background, hazy green color cast"
  ],
  [
    "nb3-192",
    "Sunken Ship Bridging Apartment Rooftops",
    0,
    "nb3-192.webp",
    1.7797,
    "Photo looking up from a courtyard between two aging apartment blocks at dusk. The barnacled, coral-covered hull of a sunken ship rests across both rooftops, bridging the gap, with sea fans and anemones growing from its rusted steel and small fish drifting around it. Above it the sky is deep blue water with faint light rays. On a balcony in the ship's shadow, an elderly woman in a floral housedress calmly waters her geraniums with a tin can, warm lamp light behind her. Teal and warm orange contrast, 35mm lens, fine grain, cinematic and tender."
  ],
  [
    "nb3-041",
    "Long-Exposure Multi-Lane Night Avenue",
    1,
    "nb3-041.webp",
    0.558,
    "A multi-lane urban street at night captured with a long exposure, featuring dynamic horizontal streaks of blurred white and yellow light from passing traffic. The slightly reflective asphalt catches the greenish-yellow glare of tall streetlights receding into the deep background. A prominent, feathery optical flare surrounds the street lamp in the upper left, while dark power lines slice diagonally across the black night sky. A parked blue car and silver hatchback anchor the left foreground, opposite several white delivery trucks parked along the right sidewalk. The scene possesses a gritty analog film aesthetic characterized by visible grain, high contrast, deep shadows, and an atmospheric cinematic tone."
  ],
  [
    "nb3-165",
    "Harsh-Flash Smartphone Blindfold",
    0,
    "nb3-165.webp",
    1.3333,
    "Subject: A young woman with dark wavy hair in a loose low bun, smooth glossy porcelain-like skin with a soft wet sheen. A smartphone is pressed flat over her eyes, back camera lens facing outward, held in place by a crumpled pale gray cloth band tied at the back of her head. A white charging cable is looped around her neck, hanging down her chest with the plug end dangling. She wears a beaded, sequined deep blue and teal jacket with tiny gold embellishments.\n\nAction: Head tilted slightly down and turned in three-quarter view, completely still, lips softly parted, expressionless.\n\nSetting: A dark baroque round room with deep navy-teal walls, ornate carved gold molding and a faded tapestry panel on the right side of the frame, and the edge of a grey marble table in the foreground.\n\nCamera: Horizontal 4:3 medium close-up from chest up, subject placed left of center with dark negative space on the right, eye level, direct on-camera flash photography look, shallow depth of field, subtle film grain.\n\nLighting: Harsh direct flash that falls off quickly into near darkness, cold teal-blue shadows, sharp specular highlights on the skin and phone glass, faint warm gold glints from the jacket and molding.\n\nStyle: Uncanny high-fashion editorial, surreal and eerie, cinematic, desaturated cold palette, glossy porcelain finish, quiet museum atmosphere.\n\nNegative: no aliens, no extra people, no text, no logos."
  ],
  [
    "nb3-255",
    "Storm Sea Water-Level Lens Splash POV",
    0,
    "nb3-255.webp",
    1.7684,
    "A cinematic forward-moving POV shot cutting through rough ocean waves at night, as if the camera is advancing just above the surface of the dark sea. Tall restless waves surge on both sides, with foamy water crashing toward the lens and droplets splashed across the camera glass. Deep blue and desaturated teal moonlight reflect faintly on the wet surface of the ocean, while the distant horizon is swallowed by darkness. The scene feels immersive and urgent, with the viewer moving directly through the stormy night sea. Rendered with shallow atmospheric haze, low-key cinematic color grading, subtle motion energy, and the mood of a 35mm film still."
  ],
  [
    "nb3-068",
    "Monochrome Cobalt Chiaroscuro Coat & Hat",
    2,
    "nb3-068.webp",
    0.667,
    "woman in flowing dark coat and wide-brimmed hat, pale illuminated face, dark dramatic makeup, standing pose, layered geometric rectangular panel backdrop, monochromatic dark blue tones, low-key studio lighting, chiaroscuro, high contrast, moody fashion photography, surreal atmosphere"
  ],
  [
    "nb3-049",
    "Salt Flats Aerodynamic Race Car at Dusk",
    1,
    "nb3-049.webp",
    1.0,
    "partially framed vintage white aerodynamic race car, single glowing headlight illuminating textured salt flats, dusky twilight, cool blue tones, distant dark mountains, moody cinematic film photography"
  ],
  [
    "nb3-191",
    "Dancer Thrusting Swirling White Textile Arc",
    0,
    "nb3-191.webp",
    0.8054,
    "A dancer in a white tunic leans back in a dynamic pose against a stark teal-black background, thrusting a flowing white fabric high into the air. Captured with a dramatic long exposure, a translucent motion-blur trail of the dancer lingers to the left, while the fabric creates a massive, sweeping vertical arc. High-contrast theatrical lighting illuminates the crisp primary figure and the soft pinkish-white swirling textile, grounded by a faint reflection on the dark, glossy floor."
  ],
  [
    "nb3-252",
    "Kitchen Doorway Giant Sperm Whale",
    0,
    "nb3-252.webp",
    1.7797,
    "A deadpan cinematic photograph of an impossible encounter in a small neighborhood restaurant after closing, horizontal 16:9.\n\nCamera on the dining-room side of an ordinary commercial kitchen doorway. A tired middle-aged waitress stands on the RIGHT, wearing a faded burgundy work shirt, a stained cream apron and practical shoes. With one hand she holds open a scuffed stainless-steel swing door with a small round window. In her other hand, she extends a wireless payment terminal toward the customer waiting beyond it.\n\nThrough the doorway is the deep open ocean, entirely underwater. A gigantic living sperm whale faces the restaurant from the dark blue water. Its enormous blunt head fills much of the opening, with its body receding into the depths. One small, slightly crumpled restaurant receipt is gently caught at the edge of its closed mouth, close enough to the threshold to be clearly visible. The whale is calm and patient.\n\nThe ocean ends precisely at the plane of the doorway. The restaurant remains dry. No water pours onto the floor. The whale stays underwater on the other side; its head does not squeeze through the door.\n\nThe waitress studies the whale with the exhausted neutrality of someone waiting for a customer to pay. No theatrical shock. Nearby are stacked chairs, a half-cleaned table and a mop bucket.\n\nWarm nicotine-yellow restaurant light contrasts with dense midnight-blue ocean, subtle cool reflected light on the waitress's face, enormous underwater depth, realistic whale skin and suspended marine particles. A carefully staged 35mm film photograph with tactile everyday details and quietly overwhelming scale. The doorway is real, not an aquarium, television or glowing portal. No legible generated text, no captions, no watermark."
  ],
  [
    "nb3-006",
    "1980s Dark Fantasy Cliffside Gatehouse 35mm Still",
    1,
    "nb3-006.webp",
    0.5625,
    "cinematic film still from a 1980s dark fantasy movie, four riders before a monumental gatehouse carved into a cliff, its enormous arch and flanking towers rising far above them, long crimson banners hanging down the stone. Beyond the gate a fortified medieval city climbs the mountain in tiers of steep slate roofs, slender towers and copper spires, disappearing into pale mist above. Warm evening sunlight strikes the upper city and the carved crest of the gate while the road and the gate passage stay deep blue in shadow, shot on 35mm film, grainy, cozy, in the style of the neverending story in 1984, 35mm film grain."
  ],
  [
    "nb3-243",
    "Villeneuve Stone Monolith in Shadow Chamber",
    0,
    "nb3-243.webp",
    1.7797,
    "In the visual style of Denis Villeneuve's Arrival and Annihilation: contemplative, quiet-dread sci-fi cinematography, anamorphic lens, muted teal-violet color grading, overcast diffused light, 35mm film grain, restrained naturalistic staging, no exaggerated poses or expressions, nothing cartoonish or toy-like. Season 3 Episode 2: a tall, weathered stone monolith etched with faint violet-glowing geometric grooves stands motionless in a dim ancient chamber, partially obscured by shadow and drifting dust, ambiguous whether it is machine or statue. No human figures. Low angle wide shot, muted cold blue and violet tones, photorealistic, no text overlays."
  ],
  [
    "nb3-050",
    "White Vintage Convertible Under Crescent Moon",
    1,
    "nb3-050.webp",
    1.0,
    "classic white vintage convertible in full side profile with top down, parked horizontally across the lower third, dark coastal setting at twilight, moody ocean with a faint cresting wave, vast heavy blue-grey misty sky, thin crisp crescent moon centered high above, low-key lighting, cool melancholic color palette, minimalist cinematic composition, underexposed analogue film aesthetic, fine grain"
  ],
  [
    "nb3-170",
    "Slow-Shutter Spinning Dancer & Stage Spotlight",
    0,
    "nb3-170.webp",
    0.667,
    "A rapidly spinning dancer captured with extreme motion blur. Long blonde hair and white costume fringes whip in dynamic sweeping arcs around a dark-clothed figure. An overhead spotlight illuminates the fluid motion against a deep blue background over a warm orange stage floor in this energetic slow-shutter photograph."
  ],
  [
    "nb3-027",
    "Mountain Peak Maid Seesaw Equilibrium",
    1,
    "nb3-027.webp",
    1.7797,
    "A low-angle, hyper-realistic cinematic photograph captures a needle-sharp, towering rocky mountain peak under a dramatic sky, surrounded by thin drifting clouds and distant hazy blue mountain ridges. Balanced perfectly on the summit tip is a long, weathered wooden plank stretched horizontally like a seesaw, with a towering neat stack of white porcelain dishes at each end. In the exact center directly above the summit, an Indonesian woman in her 30s dressed in a classic black dress maid uniform with a white apron and cap stands on one foot atop the plank, arms extended horizontally for balance, eyes locked upward on a single white porcelain plate balanced on her head. Moody golden-hour side sunlight, pronounced 35mm film grain, deep shadow detail, documentary-level realism, no logos or watermarks."
  ],
  [
    "nb3-212",
    "Motion-Blurred Storm Lighthouse & Lightning Bolt",
    0,
    "nb3-212.webp",
    1.0,
    "A single lighthouse centered in the water, characterized by an extreme horizontal motion blur and a high-contrast, long-exposure photographic technique. The dark, heavily blurred silhouette of the lighthouse emits a glowing, diffused white light from its peak. A sharp, jagged white lightning bolt streaks vertically down through the sky immediately to the right of the structure, piercing the thick, atmospheric darkness. The scene is dominated by a deeply saturated color palette of dark indigo, heavy cyan, and deep navy, with bruised magenta undertones bleeding into the dense, storm-clouded sky that fills the upper two-thirds of the frame. The lower third features the water, rendered as smooth, sweeping horizontal bands of bright teal and pale blue reflections. The entire composition features a prominent, coarse film grain texture and a soft, ethereal focus that dissolves rigid edges into flowing, cinematic color gradients."
  ],
  [
    "nb3-009",
    "Black Lake Twilight Mirror Dress",
    1,
    "nb3-009.webp",
    2.3596,
    "A lone woman in a flowing red dress standing at the edge of a perfectly still black lake at twilight, but her reflection in the water is wearing white and looking directly at the camera while she looks away, fog rolling over the water, dead trees, eerie silence, desaturated palette with only the red popping, horror cinematography, unsettling, 35mm grain"
  ],
  [
    "nb3-125",
    "Chiaroscuro Architectural Interior Snapshot",
    3,
    "nb3-125.webp",
    0.558,
    "A framed abstract art piece mounted on a wall directly above a table displaying assorted objects, captured from a steep, high-angle downward perspective with a slight Dutch tilt. Harsh, highly directional sunlight streaks diagonally across the composition, carving stark, high-contrast geometric bands of overexposed, blinding light and deep, impenetrable shadows across the artwork, wall, and table surface. The photographic rendering uses a wide-angle lens, creating a noticeable perspective distortion that slightly stretches the spatial relationships toward the edges of the frame. The aesthetic is raw and candid, resembling an unpolished architectural snapshot with a slightly grainy texture. The color grading features desaturated, muted tones, washed-out stark whites in the intense highlights, and cool, murky hues within the heavy, dramatic shadows, emphasizing stark chiaroscuro over vibrant pigmentation."
  ],
  [
    "nb3-262",
    "High-Speed White Powder Explosion Against Cobalt Sky",
    0,
    "nb3-262.webp",
    1.0,
    "dynamic explosion of brilliant white powder frozen mid-air against a deep cobalt blue sky, dense central cloud of fine dust expanding outward, scattered irregular chunks radiating in all directions, high-speed photography, stark contrast, pure white particles illuminated against a smooth dark sapphire background, crisp focus on kinetic flying debris"
  ],
  [
    "nb3-183",
    "ARRI Alexa Tempest Ocean Swell",
    0,
    "nb3-183.webp",
    1.7797,
    "Ultra-photorealistic cinematic wide establishing shot of a vast deep blue ocean under dramatic storm clouds.\n\nThe horizon is perfectly visible.\n\nPowerful ocean waves.\n\nNatural water physics.\n\nDark cinematic atmosphere.\n\nVolumetric clouds.\n\nRealistic reflections.\n\nHollywood feature film quality.\n\nARRI Alexa look.\n\n24mm lens.\n\nNo people.\n\nNo animals.\n\nNo boats.\n\nEnvironment reference only.\n\n8K."
  ],
  [
    "nb3-065",
    "Cyan-Lit Oversized White Trench Studio Pose",
    2,
    "nb3-065.webp",
    0.667,
    "Person sitting on floor looking back, oversized white coat bathed in vivid cyan light, dark sneakers, dark textured studio backdrop, moody high contrast photography"
  ],
  [
    "nb3-014",
    "Subsea Postman & Drifting Envelopes",
    1,
    "nb3-014.webp",
    1.7797,
    "Underwater cinematic film still on a deep blue seabed. An elderly postman in a classic navy wool uniform and peaked cap calmly pedals a vintage black bicycle across white sand, as if this were just another street on his route, a thin trail of silver bubbles rising from his lips. His leather mailbag hangs open, and hundreds of white paper envelopes drift up out of it, turning slowly like a bloom of jellyfish and catching shafts of sunlight that pierce down from the surface far above. A rusted red mailbox and a bent street lamp stand half-buried in the sand nearby, crusted with coral. A sea turtle glides past his shoulder. Low-angle wide shot, volumetric god rays, floating particles, soft caustic light rippling on the sand. Cool teal and cobalt palette with the red mailbox as the only warm accent. Dreamlike, melancholic, quietly heroic. 35mm film grain."
  ],
  [
    "nb3-258",
    "Labyrinthine Azure Staircase Courtyard & Deep Void",
    0,
    "nb3-258.webp",
    1.0,
    "labyrinthine architectural courtyard from a high angle, complex interlocking geometric staircases, monochromatic blue plaster walls, vibrant azure surfaces under stark sunlight, deep navy angular shadows, descending levels leading to a dark central void, minimalist surreal composition"
  ],
  [
    "nb3-038",
    "Solitary Coat Silhouette Under Outdoor Theater Facade",
    1,
    "nb3-038.webp",
    0.558,
    "A lone figure stands in a vast paved lot at night, dwarfed by a massive retro outdoor theater structure. The person wears a long dark coat, isolated within a stark, warm orange spotlight cast onto the cracked asphalt. The colossal facade behind them features a gigantic, brightly illuminated cyan rectangular display board casting an intense icy blue glow. Above this display, the tiered roofline is accented by flowing warm yellow neon lighting fixtures against the pitch-black sky. The cinematic night photography employs a wide perspective and a vibrant teal and orange color palette, creating a dramatic atmosphere through high contrast and the striking scale difference between the solitary human and the towering luminous architecture."
  ],
  [
    "nb3-030",
    "Night-Shift Crew Painting Moon Crescent",
    1,
    "nb3-030.webp",
    1.7797,
    "Cinematic shot of a gigantic glowing full moon filling most of the frame against a deep navy night sky, surrounded by wooden scaffolding, ladders and safety nets. A night-shift crew in dark-blue overalls with headlamps is painting a big curved black shadow onto the moon with huge paint rollers and spray guns, turning it into a crescent, with fresh wet paint edges and drips visible. On the edge of the moon, one worker takes a coffee break, sitting with his legs dangling over the edge holding a steaming thermos high above a tiny sleeping city. Detailed lunar crater texture, cool silver moonlight, 85mm lens compression, photorealistic magical realism, 16:9."
  ],
  [
    "nb3-017",
    "Suburban Dusk Sleeping Lawn Dragon",
    1,
    "nb3-017.webp",
    1.7797,
    "Cinematic film still, live-action, a quiet snowy suburban street at dusk in a small town, neat houses with warm glowing windows. In one front yard an enormous dark green dragon lies asleep, coiled around the whole lawn like a giant hedge, its huge head resting in the snow by the porch steps, eyes closed, a thin wisp of steam rising from its nostril and melting a round patch in the snow. Two middle-aged neighbours in winter coats stand on aluminium ladders against its scaly back, calmly wrapping warm white string lights along its spine as if decorating a hedge, and one is hanging a big green wreath on its horn. The man on the nearest ladder keeps his eyes on the strand in his hands, carefully hooking the next loop over a scale, fully focused on doing the job properly. On the sidewalk a woman walking a small dog has stopped to stare, and the second neighbour looks back at her with a polite, steady neighbourly smile, waiting for her to move on. Blue dusk light mixed with warm string lights, photorealistic, real textures, no text, no signs."
  ],
  [
    "nb3-208",
    "Tundra Brutalist Monolith & Lone Orange Parka",
    0,
    "nb3-208.webp",
    0.558,
    "A towering brutalist concrete structure rises from a barren snowy tundra. Massive grey monolithic pillars intersect with angled retaining walls, casting harsh shadows across the ice. A single figure in a bright orange parka stands near the base. The low-angle perspective and stark lighting highlight the raw concrete against the frozen landscape."
  ],
  [
    "nb3-028",
    "Antarctic Two-Story Open Freezer & Penguins",
    1,
    "nb3-028.webp",
    1.7797,
    "A high-angle wide surveillance shot displays a vast, flat Antarctic ice field stretching beneath a pallid overcast sky toward jagged mountain silhouettes. At the center stands an enormous, old-fashioned cream-painted freezer the size of a two-story house, its door gaping wide and pouring cold blue-white internal light onto the snow, shelves packed with ice trays and blocks. Two workers in bright orange parkas, white hard hats, and snow goggles labor in the foreground with an aluminium ladder and wheelbarrow while two small penguins watch curiously. Cold blue-green wash with orange parkas as the lone warm accent, fine film grain, absurd found-footage mood."
  ],
  [
    "nb3-199",
    "Twin Wetsuit Divers Suspended in Indigo God Rays",
    0,
    "nb3-199.webp",
    1.0,
    "Two silhouetted figures in wetsuits float underwater beneath a highly textured, sunlit surface. Intense sunlight pierces from above, creating radiant god rays that transition the glowing cyan water into a deep, dark indigo abyss. The wide-angle underwater photography captures the divers suspended mid-motion, emphasizing stark backlight, high contrast, and an ethereal aquatic atmosphere."
  ],
  [
    "nb3-175",
    "White Sperm Whale & Ethereal Vertical Light Shaft",
    0,
    "nb3-175.webp",
    0.558,
    "white sperm whale silhouette floating on calm water, dramatic vertical beam of ethereal light from above, deep blue ocean, grainy stippled texture, minimalist composition, monochromatic palette"
  ],
  [
    "nb3-257",
    "Tuxedoed Man Peering Through Crimson Curtain Slit",
    0,
    "nb3-257.webp",
    1.0,
    "A man in a tuxedo peers through a narrow vertical opening in closed curtains, rendered in a striking high-contrast palette of deep crimson, pitch black, and a piercing cold-white glow. The heavy curtains and the man's formal attire are engulfed in absolute, crushed-black shadows, functioning as stark silhouettes against the deeply saturated blood-red background. An intense, blinding, cold-white luminescence spills directly from the vertical slit between the fabric, harshly illuminating a narrow sliver of the man's face, a single eye, and the sharp edge of his lapel. The composition utilizes extreme chiaroscuro lighting, creating a dramatic, heavy atmosphere where black negative space dominates the frame. The rendering features heavy film grain, pronounced digital noise, and a gritty, textured surface quality, giving the scene a dark, stylized aesthetic defined by the sharp, stark clash between the pure white focal light and the brooding, monochromatic red and black environment."
  ],
  [
    "nb3-153",
    "Crimson Poppies in Matte Red Teardrop Vase",
    5,
    "nb3-153.webp",
    0.667,
    "Three vibrant orange-red poppies rise from a smooth, matte red teardrop vase resting on a dark, circular studded table. Translucent petals glow under dramatic, directional chiaroscuro lighting, revealing delicate veins and fuzzy green stems. The highest flower gently bends downward. Beside the vase sits a small round red fruit with a dried stem, accompanied by scattered, withered petals and a discarded green flower center. A deep, mottled greenish-black textured background creates a moody, atmospheric void that intensely contrasts with the vivid crimson and orange tones of the focal still life."
  ],
  [
    "nb3-095",
    "Matte Black Ceramic Pitcher on Dark Stone Slab",
    4,
    "nb3-095.webp",
    0.558,
    "A tall, matte black ceramic pitcher with subtle speckling rests on a rough, dark grey stone slab against a seamless charcoal background. The minimalist carafe features a tapered body, pouring spout, and an elongated straight handle. Dramatic low-key studio lighting highlights the vessel's rim and the jagged rock texture."
  ],
  [
    "nb3-268",
    "Monochrome Shattered Surface Starburst Impact",
    0,
    "nb3-268.webp",
    0.8054,
    "A high-contrast monochrome macro shot of a shattered, glossy surface radiating from an intensely bright central impact point against a pitch-black background. Jagged white fracture lines and viscous tendrils burst outward from the glowing core, forming a chaotic starburst pattern. The sharp, erratic cracks branch extensively, catching stark lighting to create highly reflective highlights. Brilliant white specks scatter among the sprawling fractures, emphasizing the explosive energy and sharp textures of the stark abstract composition."
  ],
  [
    "nb3-154",
    "Electric-Blue Blooming Artichoke Flowers",
    5,
    "nb3-154.webp",
    1.0,
    "two blooming artichoke flowers featuring vibrant electric blue thistle centers and green spiky bracts, long stems placed in dark gray ceramic vases, left vase tall with speckled texture, right vase short and wide with smooth matte finish, resting on a rustic wooden surface, dark moody mottled brown background, chiaroscuro lighting, fine art still life photography"
  ],
  [
    "nb3-079",
    "Herringbone Tweed Overcoat Chiaroscuro Corner",
    2,
    "nb3-079.webp",
    0.667,
    "A seated figure faces away in a dim corner beside a window with slatted blinds. They wear a dark structured hat over long dark hair and a heavy brown herringbone tweed overcoat. A black leather bag strap crosses the shoulder, and one hand rests in a pocket. Directional natural light illuminates the textured wool, casting deep shadows against a minimalist wall. The moody, cinematic fashion portrait uses a tight crop, shallow depth of field, and muted, high-contrast chiaroscuro lighting."
  ],
  [
    "nb3-245",
    "Trench Coat Silhouette in Magenta Stairwell",
    0,
    "nb3-245.webp",
    0.667,
    "A lone figure in a heavy dark trench coat stands before a closed paneled door in a dimly lit stairwell bathed entirely in deep magenta light. Seen in profile, the person casts a stark, dark silhouette directly onto the door's surface. To the right, a wooden handrail with white turned balusters angles downward into the shadows. The sparse interior features plain walls intersected by a thin horizontal trim line beneath heavy, angular ceiling beams. The scene is defined by low-key, monochromatic violet illumination and a coarse, grainy film texture, establishing a moody cinematic aesthetic."
  ],
  [
    "nb3-087",
    "Exploded View Matte Black Electric Kettle",
    4,
    "nb3-087.webp",
    0.558,
    "Exploded view of a matte black electric kettle, cylindrical main body on a highly reflective black surface, floating stainless steel inner pitcher angled mid-air, suspended circular lid, minimalist product photography, dramatic studio lighting, dark monochrome aesthetic"
  ],
  [
    "nb3-249",
    "Aerial Woodland Giant Fingerprint",
    0,
    "nb3-249.webp",
    1.7797,
    "A striking top-down aerial fine-art photograph of a secluded woodland clearing. Hundreds of individual ivory mushrooms growing from dark moss form ONE enormous human FINGERPRINT pattern: many closely spaced curving parallel ridges, unmistakable off-centre fingerprint whorl, irregular broken ridge endings. Each ridge is made of small round mushroom caps, not paint or paths. The overall fingerprint lies horizontally across the wide frame and fills most of the clearing. A lone tiny mushroom picker in a rust-red coat carrying a wicker basket stands at the edge of the whorl, dwarfed by the pattern. Dense real forest trees and ferns enclose the entire clearing at the edges. Restrained ivory, charcoal green and one rust-red accent. Soft overcast light, believable drone photograph, tactile uneven natural terrain, crisp large graphic silhouette. No luminous magic, no fog, no text, no giant hand, no human face. Landscape 16:9."
  ],
  [
    "nb3-148",
    "Oxidized Metal Goblet & Ripe Figs Chiaroscuro",
    5,
    "nb3-148.webp",
    0.558,
    "A tarnished metal goblet and a cluster of ripe figs rest on a deeply textured wooden ledge against a pitch-black void. The tall chalice on the left exhibits heavy oxidation with mottled patches of rust and dull blue across its fluted bowl. Beside it, three whole figs showcase matte skin transitioning from deep purple to pale green. Nestled in front, a halved fig exposes its vibrant pink, seedy flesh. The rough wooden shelf features prominent grain, deep fissures, and a jagged edge. Dramatic chiaroscuro lighting strikes from the left, illuminating the tactile textures of the fruit and metallic patina while casting soft shadows into the dark, classical still life setting."
  ],
  [
    "nb3-213",
    "Nocturnal Wall of Black Water Chasing Boat",
    0,
    "nb3-213.webp",
    1.7797,
    "Sea-level view from the stern of a racing vessel at night: a towering wall of black water rising behind it, chasing, the wave face folded and violent, cold moonlight on the crests. Desaturated blue-black grade, deep ink shadows, subtle film grain, cinematic film still, editorial, no people, no text"
  ],
  [
    "nb3-084",
    "Suspended Silver Compact Digital Cameras",
    4,
    "nb3-084.webp",
    0.667,
    "two silver compact digital cameras suspended by thin black cords, extended black zoom lenses, brushed metal bodies, left camera facing forward, right camera in side profile, dark seamless background, low-key studio lighting, soft metallic reflections"
  ],
  [
    "nb3-222",
    "Levitating Black Slab & Shaft of Light",
    0,
    "nb3-222.webp",
    1.7797,
    "High-contrast shadow world: a huge levitating slab of dead ground cutting a razor-sharp black silhouette against a blazing pale grey sky, its upper lip catching a hard white specular highlight, the air underneath pure crushed black with a single thin shaft of light spearing through the dust. Absolutely no buildings, no structures, no ruins, no people, no vegetation. Extreme dynamic range, near-black shadows and blown-out sky, hard-edged volumetric light, tiny suspended stones glittering as bright points. Photoreal cinematic environment plate, monochrome slate palette with one cold blue accent, deep blacks, film grain."
  ],
  [
    "nb3-077",
    "Monochrome Grain Oversized Black Coat Silhouette",
    2,
    "nb3-077.webp",
    0.8054,
    "figure in oversized black coat looking down, face obscured in shadow, long windswept dark hair, plain light background, black and white photography, heavy film grain, high contrast, moody editorial"
  ],
  [
    "nb3-246",
    "Floating Broken Concrete Crown Amphitheater",
    0,
    "nb3-246.webp",
    1.3333,
    "1. Subject + Identity:\nA lone human silhouette stands centered inside a vast dry desert amphitheater, facing a gigantic floating crown made of broken concrete fragments suspended in midair. The figure is small, fully clothed, seen from behind, calm and motionless.\n\n2. Outfit + Accessories:\nLong black structured coat, straight trousers, simple boots, no logos, no jewelry, no headwear. The clothing stays matte fabric. Silver tone comes from lighting and color grade only.\n\n3. Environment + Setting:\nEmpty dry desert basin with cracked pale ground, circular amphitheater-like terrain, distant low mountains, clean negative space, no water, no wet ground, no reflections. Fine silver dust floats around the crown fragments.\n\n4. Composition + Camera:\nVertical 4:5 image. Wide cinematic establishing shot. Subject centered in the lower third. Floating crown centered in the upper middle of frame. 35mm lens, RED V-RAPTOR, Hawk V-Lite lens, f/1.4, massive scale contrast.\n\n5. Lighting:\nHard flash-like silver light from front-left, platinum highlights on concrete fragments, deep graphite shadows on the ground, sharp rim light around the figure, subtle haze in the air, no warm sunlight.\n\n6. Style + Film:\nCinematic surreal realism, silver-image aesthetic, brutalist luxury fantasy, Kodak Vision3 500T, fine grain, crunchy contrast, cold pewter-gray grade, high-fashion editorial stillness.\n\n7. Realism:\nRealistic concrete texture, believable dust particles, natural shadow direction, sharp ground cracks, physically clean floating fragments, no plastic surfaces, no AI smoothing, no melted geometry.\n\n8. Exclusions:\nNo eye motif. No monolith. No wings. No staircase. No wet ground. No reflections. No chrome body. No colorful accents. No painterly style. No cartoon look. No text. No extra people. No warped fragments. No headwear."
  ],
  [
    "nb3-209",
    "Catastrophic Coastal Volcano Lava & Rainstorm",
    0,
    "nb3-209.webp",
    1.0,
    "A catastrophic volcanic eruption ravages a mountainous coastal landscape beneath a sky choked with dense black ash. On the right, a towering volcano spews a colossal smoke plume while glowing orange lava rivers carve down its slopes. The adjacent coastline is engulfed in widespread, fiercely burning fires. Dark, turbulent ocean waters fill the foreground, where falling fiery debris strikes the surface, creating sharp white splashes. To the far left, a heavy, localized rainstorm is illuminated by pale daylight piercing the atmospheric gloom. The cinematic panoramic digital matte painting dramatically contrasts vivid fiery oranges against muted charcoal grays and oceanic blues."
  ],
  [
    "nb3-090",
    "Matte Black Audio Deck & Gold Spindles",
    4,
    "nb3-090.webp",
    0.558,
    "High-angle close-up of a matte black audio device on a reflective dark grey surface. A clear acrylic dust cover protects polished gold cylindrical spindles. The textured side casing features a grid of circular ventilation holes beside recessed jacks and gold knobs. Crisp studio lighting emphasizes minimalist industrial design and sharp material contrasts."
  ],
  [
    "nb3-228",
    "Blue-Hour Supercell Cloud-to-Ground Bolt",
    0,
    "nb3-228.webp",
    1.7797,
    "Towering late-summer supercell thunderstorm dominating the horizon at mid-evening blue hour, enormous charcoal and deep indigo cumulonimbus clouds with sculpted turbulent structure, brilliant branching cloud-to-ground lightning illuminating the entire sky for a split second, warm humid atmosphere after a hot day, rain curtains visible in the distance, lush emerald trees and fields gently swaying in the wind, wet pavement and puddles reflecting flashes of lightning, soft golden glow lingering along the western horizon beneath the storm, dramatic cloud contrast, rich natural colors, breathtaking scale, peaceful yet powerful, authentic meteorological realism, hyperreal documentary photograph, “you’re really there” feeling, late-1990s Kodak disposable camera photograph, harsh on-camera flash subtly illuminating nearby foreground despite the dark sky, realistic analog grain, slight underexposure, natural motion blur from rain, imperfect amateur composition, realistic atmospheric haze, physically accurate lighting, absolutely no CGI, no cinematic lighting, no fantasy elements, National Geographic-quality weather photography, vertical composition"
  ],
  [
    "nb3-062",
    "Baroque Salon Shearling Coat Editorial",
    2,
    "nb3-062.webp",
    0.75,
    "A slightly low-angle, oblique environmental full-body long shot frames a young white woman standing in a window-side wall corner of an ornate historic interior with baroque plasterwork and an antique marble-topped console. She wears an oversized, full-length cream shearling fur coat with brown suede sleeves, paired with a fitted high-neck cream top and a flowing white floral lace skirt, a black beaded headband and statement necklace. Soft yellow-cast window light envelops the scene, muted earthy beige, antique gold, and off-black palette, high-end digital editorial photography with crisp details and soft intentional diffusion."
  ],
  [
    "nb3-182",
    "Mid-Air Pole Acrobat Split in Chiaroscuro",
    0,
    "nb3-182.webp",
    0.8054,
    "Male acrobat suspended mid-air performing a dynamic split on a vertical metal pole, single-handed grip, wearing a light grey long-sleeve shirt and dark sweatpants, barefoot, dramatic low-key lighting, stark black background, motion blur on head and feet, high contrast athletic photography"
  ],
  [
    "nb3-155",
    "Papery Garlic Bulbs Chiaroscuro Macro",
    5,
    "nb3-155.webp",
    1.0,
    "three heads of garlic and two loose cloves in a dramatic still life, papery skins in silvery white and pale purple hues, left bulb showing dried root fibers, center bulb partially peeled revealing reddish-pink inner cloves, loose golden-brown cloves resting on a dark polished wooden surface with subtle reflections, solid black void background, stark chiaroscuro lighting, deep shadows, fine art macro photography, moody aesthetic, highly detailed crisp textures"
  ],
  [
    "nb3-235",
    "Monochrome Abyssal Descent & Shafts of Light",
    0,
    "nb3-235.webp",
    0.558,
    "black and white underwater photography, silhouette of a lone swimmer descending into a deep ocean abyss, body angled downward with kicking legs, undulating textured water surface above, dramatic shafts of sunlight piercing the dark depths, looming black mass framing the left edge, pitch black void below, high contrast, cinematic wide aspect ratio, moody ethereal atmosphere"
  ],
  [
    "nb3-109",
    "Austere Minimalist Black Cube Behind Concrete Wall",
    3,
    "nb3-109.webp",
    0.558,
    "A stark minimalist black cube building stands behind a long horizontal concrete wall under a flat white sky. The dark structure features a single small square window emitting a soft warm glow. A thick textured concrete barrier stretches across the foreground, interrupted by a narrow gap revealing illuminated stairs. Slender, bare sapling trees rise from the dark ground, contrasting with the massive geometric forms. The front-on composition emphasizes rigid rectangular shapes, deep shadows, and high-contrast tones, creating an austere architectural scene."
  ],
  [
    "nb3-251",
    "Mid-Stride Chiaroscuro Silhouette in Cyan Fog",
    0,
    "nb3-251.webp",
    1.0,
    "A man walking on a path, engulfed in deep, low-key chiaroscuro lighting and thick volumetric fog. The heavily shadowed figure is captured in mid-stride, rendered as a stark silhouette against a pitch-black background. A single, intense directional light source from the upper left rear pierces the haze, casting a sharp, glowing rim light along the left edges of the man's form and illuminating the atmospheric mist with cold, monochromatic cyan and deep teal hues. The unlit portions of the path and the right side of the composition fade completely into solid black shadows. The visual execution mimics vintage analog film stock, characterized by a slightly soft optical focus, elevated black levels, and pronounced, coarse film grain that adds heavy texture to the deep shadows and softly diffused light."
  ],
  [
    "nb3-080",
    "Matte Black Cylindrical Cosmetic Case",
    4,
    "nb3-080.webp",
    0.558,
    "Cylindrical cosmetic case, matte black textured body, polished silver vertical stripe and trim, resting upright on a highly reflective dark surface, clear downward reflection, radial gradient background fading to black, high-end studio product photography, dramatic lighting, luxury aesthetic, centered composition"
  ],
  [
    "nb3-185",
    "Shutter-Drag Motion Blur Woman in Cargo Jumpsuit",
    0,
    "nb3-185.webp",
    1.0,
    "A high-contrast, black-and-white photograph captures a woman in a baggy jumpsuit with dramatic horizontal motion blur trailing behind her against a pitch-black background. The woman stands facing left, wearing a loose-fitting jumpsuit detailed with prominent cargo pockets. Her hands, encased in gloves, are raised and clenched into tight fists near her shoulders. The front-facing edge of her form is captured in sharp, luminous detail, while a sweeping, smeared shutter-drag effect creates a soft, ghosted trail of her silhouette and clothing stretching toward the right. She stands on a dark, subtly textured surface that reflects a minimal, muted sheen, grounding her in the solid black void of the surrounding environment. Stark chiaroscuro lighting highlights the crisp ridges of the heavy fabric and the structural shape of the gloves, contrasting heavily with the smooth, streaky gray gradients of the motion trails. The purely monochromatic palette utilizes intense directional illumination and deep shadows to emphasize the kinetic energy of the exposure."
  ],
  [
    "nb3-101",
    "B&W Wired-Glass Grid Missing Pane",
    3,
    "nb3-101.webp",
    0.7464,
    "A high-contrast black and white photograph taken from inside a dark room, looking outward and slightly downward through a large industrial window or skylight composed of a grid of square wired-glass panels — each pane frosted, textured with a fine embedded wire mesh pattern, mounted in a heavy black metal frame divided into roughly 20 equal square cells arranged in rows and columns, filling almost the entire frame. Within this grid, one single pane near the upper-center-right is completely missing or open, revealing a bright, sunlit exterior courtyard beyond with pale concrete ground and a small, distant male figure walking briskly across the open space. Immediately to the right, one adjacent glass pane is hinged outward like a small vent. Gritty high-contrast documentary black and white, visible film grain, deep blacks, no color, no text, no watermark."
  ],
  [
    "nb3-167",
    "Chiaroscuro Monochrome Track Sprinter in Darkness",
    0,
    "nb3-167.webp",
    0.667,
    "A high-contrast, black and white photograph of a man sprinting on a track against a pure black void. The athlete is illuminated by intense, low-key directional lighting that creates stark white highlights on his face and leading shoulder. Deep chiaroscuro shadows carve his musculature. Extreme shallow depth of field isolates the sharp focus on his forward features, while his trailing limbs, torso, and the ground below dissolve into a heavy, ethereal blur. The monochromatic composition features soft film grain, creating a dramatic atmosphere that entirely isolates the runner in profound darkness."
  ],
  [
    "nb3-104",
    "Cantilevered Volume Over Gravel Courtyard",
    3,
    "nb3-104.webp",
    0.558,
    "minimalist modern architecture, stark black and white photography, smooth white walls intersecting vertical corrugated black metal, large rectangular window with thick black frames reflecting an overcast sky, sharp cantilevered volume casting a geometric shadow, grey gravel ground, low angle perspective, abstract composition"
  ],
  [
    "nb3-173",
    "Ghostly Long-Exposure Combat Figures & Ropes",
    0,
    "nb3-173.webp",
    1.0,
    "two ethereal human figures in dynamic combat, extreme motion blur creating ghostly white smoke-like silhouettes, thick horizontal white ropes intersecting across a pitch black background, faint red kinetic streaks, abstract fluid overlapping forms, long exposure photography, high contrast lighting"
  ],
  [
    "nb3-003",
    "Seaside Ferris Wheel Deadpan 35mm Heist Film Still",
    1,
    "nb3-003.webp",
    1.7797,
    "Candid deadpan 35mm heist comedy film still, low angle from a seaside pier boardwalk on an overcast day: two bank robbers sit side by side in an open red ferris wheel gondola that is slowly coming down to the boarding platform, both gripping the steel safety bar with gloved hands, their legs and boots tucked inside the gondola, two bulging money sacks squeezed between them. On the wooden platform below, two police officers in flat peaked caps wait patiently with their arms crossed, looking up at them. Beside the controls the bored ride operator in a grey cardigan sips tea from a plain paper cup. White steel wheel structure against a flat grey sky. Natural muted colours, real skin texture, natural hands, fine film grain, tense deadpan mood, nobody looks at the camera."
  ],
  [
    "nb3-254",
    "Neo-Noir Wide-Brimmed Hat Silhouette in Magenta Doorway",
    0,
    "nb3-254.webp",
    1.0,
    "Silhouetted figure in a wide-brimmed hat and long coat standing in a glowing doorway, heavy misty atmosphere, bright backlight spilling into a dark industrial room, deep magenta and purple color grading, large exhaust fan above gridded windows, wooden barrel in foreground, high-contrast neo-noir lighting, dramatic volumetric haze"
  ],
  [
    "nb3-151",
    "Deep Purple Artichokes Chiaroscuro Still Life",
    5,
    "nb3-151.webp",
    1.0,
    "A tightly packed cluster of deep purple and muted green artichokes rests on a textured taupe wooden table against a dramatic dark background. The central artichoke sits highest in the pile, its thick green stem angled downwards to the right, surrounded by others displaying overlapping, pointed bracts. Moody still life photography employs striking chiaroscuro lighting from the left, casting rich shadows across the vegetables and plunging the right background into pure blackness. A faint grey-brown gradient illuminates the left background. Sharp focus on the highest artichoke emphasizes the organic geometric patterns and rich plum hues of the produce in high contrast."
  ],
  [
    "nb3-267",
    "Cascade of Silvery-Cyan Shattered Glass Shards",
    0,
    "nb3-267.webp",
    0.667,
    "A dense cascade of fragmented, crystalline particles suspended against a pure black void. The upper right teems with tightly packed, highly illuminated silvery-white shards reflecting intense, harsh light. As the jagged flakes scatter diagonally into the darkness, they transition into shimmering shades of deep cyan and metallic blue. The abstract, macro-level composition highlights sharp, multifaceted textures resembling shattered glass or crushed ice, emphasizing high-contrast lighting and glowing specular highlights across the floating debris."
  ],
  [
    "nb3-083",
    "Polished Silver Road Bicycle Studio Profile",
    4,
    "nb3-083.webp",
    0.8054,
    "polished silver road bicycle in side profile, black drop handlebars, black fork, thick black tires, disc brakes, rear wheel stand, dark seamless studio background, dramatic lighting, soft floor reflection"
  ],
  [
    "nb3-188",
    "Monochrome Ballet En Pointe Back Kick Motion Blur",
    0,
    "nb3-188.webp",
    1.0,
    "black and white photography, female ballet dancer en pointe, flowing dress, sweeping motion blur trailing a high back kick, gracefully raised arms, sharp focus on face and torso, dark smoky studio backdrop, high contrast spotlighting"
  ],
  [
    "nb3-136",
    "Curved Concrete Wall & Single Palm Frond Vase",
    3,
    "nb3-136.webp",
    0.558,
    "curved matte gray concrete wall, low wrapping ledge, diagonal beam of sunlight, dappled foliage shadows, smooth concrete floor, beige cylindrical vase with single green palm frond, deep terracotta geometric block, small teal curved object, minimalist interior, serene architectural rendering, clean lines"
  ],
  [
    "nb3-269",
    "Winter Stampede Galloping Horse Panning Motion Blur",
    0,
    "nb3-269.webp",
    0.558,
    "A pale-faced horse gallops in sharp profile, surrounded by the heavy motion blur of a winter stampede. Slow-shutter panning photography transforms the accompanying horses and snowy ground into dynamic, kinetic streaks. The desaturated palette of earthy browns, greys, and stark whites creates an ethereal, high-speed atmosphere."
  ],
  [
    "nb3-145",
    "Monochrome Medium-Format Cliff & Overcast Ocean",
    5,
    "nb3-145.webp",
    0.667,
    "A stark, monochromatic landscape featuring a sheer, craggy cliff face crowned with sparse trees on the right, plunging down toward an expansive ocean on the left. The steep, rugged rock formations rise vertically along the right side, their irregular, textured surfaces rendered in deep, heavy blacks. Slender, silhouetted tree trunks and branches jut outward from the jagged cliff top. Below and to the left, the vast ocean stretches outward, its surface a continuous, flat expanse of pale gray merging seamlessly with a uniform, overcast sky at a soft horizon line. Captured in high-contrast black and white with a square format, the image exhibits a vintage medium-format film aesthetic. Heavy, tactile film grain permeates the frame, accompanied by a soft, diffuse atmospheric haze. The flat, diffuse lighting creates stark, graphic silhouettes of the cliff and trees against the luminous, blank gray backdrop, producing a deeply minimalist and austere visual atmosphere."
  ],
  [
    "nb3-241",
    "Sculptural Pitch-Black Coat & Motion-Blurred Headpiece",
    0,
    "nb3-241.webp",
    0.667,
    "Pale figure in profile looking downward, swathed in a voluminous pitch-black structural coat. An angular black headpiece shows subtle motion blur. High-contrast lighting highlights the face against a minimal grey gradient background, leaving the garment in deep shadow."
  ],
  [
    "nb3-011",
    "Edge of the Earth & World Turtle",
    1,
    "nb3-011.webp",
    1.7797,
    "A cinematic fantasy still of exactly two ordinary tourists standing at the literal edge of the Earth. Both hold unfolded paper maps and stare down over a rocky cliff. To their left, a broad river pours over the edge in a huge waterfall that vanishes into the clouds. To their right, far below, the enormous head of a turtle emerges from beneath the continent. Its neck visibly connects to the curved shell supporting the cliff, with forests and mountains stretching across its back. The turtle’s eye alone is bigger than either tourist.\n\nShoot from above and slightly behind the tourists, looking down past their shoulders. Keep both maps, the waterfall, the exposed shell, and the turtle’s head clearly visible in one frame. Golden sunlight catches the falling water and the turtle’s scales. Photorealistic fantasy, wide 24mm lens, 16:9."
  ],
  [
    "nb3-265",
    "Shattering Dark Basalt Rock & Crystalline Core",
    0,
    "nb3-265.webp",
    1.3208,
    "shattering dark basalt rock suspended in mid-air, jagged black stone fragments pulling apart along a deep central fissure, exploding core emitting a burst of scattering crystalline droplets and sparkling diamond-like shards, rough matte texture of exterior stone contrasting with highly reflective interior particles, isolated on a smooth light grey gradient background, freeze-frame high-speed photography, macro perspective, dramatic studio lighting, minimalist composition, crisp edge definition"
  ],
  [
    "nb3-115",
    "Blush-Pink Rock Oasis & Reflective Rectangular Pool",
    3,
    "nb3-115.webp",
    1.0,
    "A minimalist architectural oasis built into textured blush-pink rock formations. Pristine white concrete stairs descend into a perfectly still, dark rectangular pool. The glassy water clearly reflects the craggy rocks, while submerged steps create geometric rhythm. A sleek metal handrail and two white conical bollards flank the water's edge. Small tufts of orange flora dot the stone. The hyper-realistic scene features crisp daylight and sharp shadows, contrasting organic rock with clean modern lines."
  ],
  [
    "nb3-260",
    "Flash-Lit Car Explosion & Suspended Metal Shards",
    0,
    "nb3-260.webp",
    0.558,
    "A rapidly expanding explosion fracturing a car into jagged metal shards and flying debris, suspended mid-air above a wet, gridded concrete surface surrounded by pitch darkness. The expanding mass of twisted automotive metal and shattered glass is illuminated by a singular, piercing, high-intensity artificial light source positioned off-camera to the upper left, plunging the background into an impenetrable black void. Elongated, razor-sharp, deeply saturated shadows of the disintegrating vehicle and airborne fragments stretch diagonally across the gleaming, puddle-streaked pavement toward the lower right foreground. Crisp, radiant starburst specular highlights flare intensely off the reflective metallic debris and the water-slicked ground. The composition is rendered in stark, high-contrast flash photography, utilizing a medium-wide, slightly elevated perspective and a cold, desaturated color palette of deep blacks, concrete grays, and glaring stark white light, capturing the frozen kinetic energy with severe chiaroscuro and infinite depth of field."
  ],
  [
    "nb3-086",
    "Braun-Inspired Silver Portable Radio",
    4,
    "nb3-086.webp",
    0.558,
    "sleek silver rectangular portable radio, brown leather top strap, circular perforated speaker grill, large metallic tuning dial, vertical slider switch, black side panels, minimalist industrial design, dark background fading to light grey reflective surface, dramatic studio lighting"
  ],
  [
    "nb3-214",
    "Monochrome Flare Burst & Falling Spark Streaks",
    0,
    "nb3-214.webp",
    0.558,
    "long exposure monochrome photograph, heavily blurred dark silhouette holding intensely glowing flares, bright bursts of light erupting into thick billowing white smoke plumes, downward streaks of falling sparks, faint ground, pitch black void background, high contrast, grainy texture, chaotic motion blur"
  ],
  [
    "nb3-156",
    "Grazing Horse Silhouette in Misty Forest",
    5,
    "nb3-156.webp",
    1.791,
    "A stark black silhouette of a horse grazing in a misty forest. The solid form of the horse stands in profile, head lowered into a field of muted green grass alongside a thin, dark horizontal wire fence. Tall, perfectly straight black tree trunks rise vertically into a thick, swirling grey fog that heavily obscures the deep background. The deeply atmospheric scene uses a desaturated palette of blacks, greys, and pale olive greens. Diffused lighting emphasizes the profound depth and slightly grainy texture, creating a moody, cinematic composition defined by sharp foreground outlines contrasting against the hazy, luminous mist."
  ],
  [
    "nb3-203",
    "Towering Jagged Sea Stacks & Explosive White Spray",
    0,
    "nb3-203.webp",
    1.0,
    "towering jagged sea stacks rising dramatically from turbulent ocean waters, stark black stone silhouettes against a flat hazy grey sky, violently crashing waves breaking over dark coastal boulders, explosive white sea spray and churning foam contrasting heavily with pitch-black rock formations, dark wet sand beach sweeping across the lower foreground, moody atmospheric black and white landscape photography, stark high contrast, noticeable film grain, cinematic framing"
  ],
  [
    "nb3-076",
    "Plaid Overcoat & Cable-Knit Wide Studio Portrait",
    2,
    "nb3-076.webp",
    0.558,
    "A man sits dynamically on a wooden stool against a seamless grey studio backdrop. He wears a thick cream cable-knit sweater beneath a brown plaid overcoat and grey trousers. One leg extends directly toward the lens, producing an extreme foreshortened perspective of a black leather dress shoe with white stitching dominating the immediate foreground. He gazes upward with his left hand resting behind his ear. Crisp directional lighting casts soft shadows across his face, emphasizing the rich textures of the varied fabrics. The editorial portrait utilizes a wide focal length to juxtapose the oversized foreground shoe against the sharply focused seated figure."
  ],
  [
    "nb3-196",
    "Dizzying Chasm Precipice & Rusted Railing Vertigo",
    0,
    "nb3-196.webp",
    0.667,
    "A dizzying high-angle perspective plunges into a colossal stone chasm blending natural rock formations with monumental brutalist architecture. Two hands in the extreme foreground grip a rusted metal railing over the precipice. Steep, jagged grey stone walls descend precipitously, featuring carved staircases and balconies populated by tiny human figures emphasizing the immense scale. A white industrial crane mechanism hoists a massive cubic stone block on the left. The towering, striated rock faces drop into sunlit, misty depths where the enclosure opens to a bright distant clearing with faint trees. The architectural visualization employs extreme verticality, high contrast lighting, and intricate stone textures."
  ],
  [
    "nb3-088",
    "Macro Profile of Sleek Digital Timepiece",
    4,
    "nb3-088.webp",
    2.3333,
    "A macro profile shot of a sleek digital timepiece against a dark gray gradient background. The rectangular face features smooth, rounded corners and a glossy black glass display catching a sharp horizontal reflection. The highly polished dark metal casing curves seamlessly into a brushed stainless steel link bracelet with flat, interlocking horizontal segments. A small circular control knob protrudes from the right edge. Studio lighting highlights the sleek metallic textures, creating a moody, high-contrast, minimalist industrial aesthetic with a shallow depth of field."
  ],
  [
    "nb3-220",
    "Interlocking Monolithic Hillside Slabs & Tiny Figures",
    0,
    "nb3-220.webp",
    0.558,
    "A towering, monolithic grey monument of intersecting vertical slabs dominates a rolling hillside of dry scrub grass under a dramatic overcast sky. The minimalist brutalist structure features a striking gradient texture of dark, stippled patterns sweeping across its stark facade. Tiny human figures traverse undulating dirt paths around the base, highlighting the immense scale of the architecture alongside a small rectangular entrance. The scene features a moody cinematic atmosphere with a distant hazy horizon stretching to the right."
  ],
  [
    "nb3-057",
    "Surreal Floral Wallpaper Camouflage Living Room Portrait",
    2,
    "nb3-057.webp",
    0.7482,
    "Surreal fine-art photograph, 4:5, an ordinary living room completely covered floor to ceiling in faded floral wallpaper, every piece of furniture, the sofa, the lamp, the mantel clock and the rug wrapped in the exact same pattern, a woman standing in the middle so camouflaged that only her face and hands remain bare skin, she stares straight into the lens with a flat unreadable expression, shot on a 50mm lens at f/5.6 at eye level from the doorway, single soft window light from the left creating gentle gradients across the pattern, muted dusty rose and sage palette, subtle film grain, hyperreal fabric texture."
  ],
  [
    "nb3-189",
    "Lone Warrior Mountain Ridge Storm",
    0,
    "nb3-189.webp",
    0.558,
    "Black and white cinematic photo, a lone warrior in traditional robes walking away from camera along a narrow stone mountain path, mist rising from the valley below, dark storm clouds gathering on the horizon ahead, dramatic side lighting, grainy film texture, high contrast, vertical 9:16 composition"
  ],
  [
    "nb3-158",
    "Two White Horses in Foggy Wildflower Meadow",
    5,
    "nb3-158.webp",
    1.0,
    "Two pale white horses stand in a dense, misty sage-green meadow dotted with tiny white wildflowers. The left horse turns its head slightly toward the flank of the right horse. Heavy fog completely obscures the background, creating a moody, minimalist cinematic composition with soft, diffused natural lighting and a muted, ethereal color palette."
  ],
  [
    "nb3-197",
    "Solitary Figure Facing Storm Lighthouse & Lightning",
    0,
    "nb3-197.webp",
    0.558,
    "monochromatic surreal seascape, solitary dark silhouette of a figure standing on jagged rocks facing a distant illuminated lighthouse, massive ominous storm clouds on the left half, blinding atmospheric light and a vertical lightning strike on the right half, crashing frothy ocean waves, high contrast chiaroscuro, dense mist, epic scale"
  ],
  [
    "nb3-056",
    "Scottish Highlands Monumental Couture Draped Silhouette",
    2,
    "nb3-056.webp",
    1.7872,
    "Editorial fashion photograph, medium format. Diffuse cold light, low overcast sky, thin mist clinging to the ground, soft contrast with no hard shadow. Humanoid bold figure of exaggerated height, roughly 3 meters tall, with entirely normal, anatomically correct human proportions — not stretched or distorted, simply scaled up in stature, like the reference photographs. Upright, still, hieratic posture, wearing a minimalist draped coat-dress with a clean silhouette, fluid fabric pooling to the ground. Desaturated cold palette: slate grey, steel blue, muted moss green, bone white, pockets of glacier blue. Strong film grain, heavy silver-halide texture, soft halation on highlights, moderate depth of field. Photoreal photography, not illustration, not CGI, no glossy digital render sheen. Location is the Scottish Highlands moorland — rolling hills to the horizon, heather and low grasses, mist clinging to the terrain, a loch or standing stones optionally in the background."
  ],
  [
    "nb3-195",
    "Macro Flour Dust Freeze-Frame Explosion",
    0,
    "nb3-195.webp",
    0.5625,
    "Photorealistic cinematic still, black and white, shot on Arri Alexa 35, Zeiss Master Prime 85mm, T1.8 aperture, extreme close-up macro, flour dust particles exploding in slow motion freeze frame, single hard backlight source behind the cloud catching every particle, flour mist glowing luminous against pure black background, particles ranging from dense cloud left to sparse floating specks right, light refracting through flour cloud like perfume mist, sparkle catchlights on larger particles, completely abstract no product visible, feels like expensive perfume advertisement not flour, crushed blacks, no pure whites slightly darkened highlights, heavy 35mm film grain, cinematic 2.39:1"
  ],
  [
    "nb3-097",
    "Brushed Silver Dial & Red Needle Extreme Macro",
    4,
    "nb3-097.webp",
    1.791,
    "An extreme macro photograph of a brushed silver metallic dial featuring a strikingly thin, vibrant red indicator needle extending vertically down the center. The needle aligns with a raised, glossy black geometric marker near the bottom curve. Small rectangular tick marks line the outer lower edge. Shot with a shallow depth of field, the peripheral dark shapes fade into smooth bokeh while the central red line and black elements remain in sharp focus. Subtle micro-scratches on the convex protective glass cover catch soft, diffused light, highlighting the minimalist industrial design."
  ],
  [
    "nb3-184",
    "Colossal Brutalist Desert Archway & Lone Scale Figure",
    0,
    "nb3-184.webp",
    0.667,
    "colossal brutalist concrete archway, barren desert landscape, steep stepped triangular buttresses, tiny lone human figure at the base highlighting monumental scale, stark black and white photography, high contrast geometric shadows, minimalist composition"
  ],
  [
    "nb3-071",
    "High-Key Sculptural White Coat & Metallic Wide-Brim Hat",
    2,
    "nb3-071.webp",
    0.558,
    "avant-garde fashion editorial, figure in an oversized white coat with deep sculptural folds and front buttons, hands tucked in pockets, deep V-neckline, tall metallic blue-grey hat with a dramatically angled wide brim, severe dark shadow obscuring the upper face, pure white studio background, high-key lighting, stark contrast, minimalist aesthetic, architectural fashion photography"
  ],
  [
    "nb3-060",
    "Cream Studio Streetwear Lookbook",
    2,
    "nb3-060.webp",
    1.7872,
    "Premium streetwear campaign photo, full body young man in oversized black graphic hoodie (abstract print, no logos, no text) and loose grey cargo pants, standing relaxed, calm neutral expression, mouth closed, warm cream seamless studio backdrop, placed in right third, large empty space on left, soft directional light, subtle shadow, high-end editorial catalog"
  ],
  [
    "nb3-105",
    "Intersecting White Stucco Planes Under Azure Sky",
    3,
    "nb3-105.webp",
    1.3208,
    "Minimalist white architectural walls intersect under a clear azure sky dotted with faint clouds. Two prominent solid white planes frame a narrow open corridor leading to a recessed structure. The flat ground and textured stucco surfaces are painted stark white. Direct, harsh sunlight casts sharp, angular grey shadows diagonally across the architecture, emphasizing the clean, high-contrast geometric composition."
  ],
  [
    "nb3-143",
    "Blown Clear & Frosted Glass Botanical Sculpture",
    5,
    "nb3-143.webp",
    1.0,
    "A delicate glass sculpture of an abstract botanical form stands against a smooth gradient transitioning from pale ice blue to warm pinkish-white. The structure features intertwining, highly polished transparent glass stems curving gracefully upwards. Attached to these clear vines are bulbous, droplet-shaped, and petal-like formations crafted from frosted, milky-white glass. These opaque elements cluster like organic buds, displaying smooth, fluid contours. Studio lighting casts crisp highlights and reflections along the transparent curves, emphasizing the refractive qualities of the material. The macro composition contrasts the crystal-clear structural supports with the soft, ethereal opacity of the blooming appendages."
  ],
  [
    "nb3-107",
    "Monolithic Concrete Block Above Misty Ocean",
    3,
    "nb3-107.webp",
    1.0,
    "A monolithic brutalist concrete structure hovers directly above a misty dark ocean. The massive gray architectural block features a rectangular cutout at its base, revealing a warm glowing glass-enclosed interior and a flat cantilevered deck. A tiny silhouetted figure stands on the deck, emphasizing the immense scale of the building. Dark smooth rocks sit in the calm, long-exposure blurred water in the foreground. The heavy overcast sky blends seamlessly with the vast horizon, creating a moody, ethereal, and hyper-minimalist architectural composition."
  ],
  [
    "nb3-140",
    "Glass Cloche Encasing Tactile Narcissus Specimen",
    5,
    "nb3-140.webp",
    0.667,
    "A pristine glass cloche encases a delicate botanical sculpture of blooming daffodils and narcissus flowers against a seamless white background. The crafted flora features vibrant yellow and crisp white textured petals on tall, vibrant green stems. At the base, brown teardrop-shaped bulbs with intricate, wiry root systems rest directly on a cream-colored surface framed by a round wooden embroidery hoop with a small brass clasp. High-key studio lighting accentuates the curved reflections on the clear glass dome and the tactile, lifelike details of the faux botanical specimen."
  ],
  [
    "nb3-164",
    "Close-Up Fencers Face-Off in Wire Mesh Masks",
    0,
    "nb3-164.webp",
    1.0,
    "two fencers in close-up profile facing each other, wire mesh fencing masks almost touching, stark white protective jackets with high collars, left mask with a red painted top, right mask with red accents on the front grid, faint silhouettes of faces visible through the metal mesh, dark hair exposed behind black head straps, pure white high-key background, bright backlit illumination, symmetrical composition, stark contrast, sharp focus on metallic textures, minimalist photography"
  ],
  [
    "nb3-058",
    "Cloud-Leaping Streetwear Editorial",
    2,
    "nb3-058.webp",
    0.8054,
    "An editorial fashion photograph shot from a low angle looking up at a lone figure leaping through the air against a bright sky filled with soft billowing clouds, seen from below so the body towers dynamically over the viewer. The figure wears oversized editorial streetwear, caught mid-jump with strong gesture and extended limbs, wisps of cloud and light haze swirling around the legs. Cinematic and atmospheric, muted desaturated palette with a single restrained colour accent, soft diffuse daylight. Authentic analog film photography, visible 35mm grain, natural motion, believable depth and full integration with no composite or cut-out look. Editorial impact and movement with generous negative space. Shot on a medium-format film camera, smooth tonal gradients, high-fidelity detail. 4:5 vertical. No text, no logos, no harsh light, no clutter."
  ],
  [
    "nb3-138",
    "Suspended Textile & Brass Wire Botanical Bulbs",
    5,
    "nb3-138.webp",
    1.0,
    "textile art sculpture of sprouting plant bulbs, suspended over a wooden embroidery hoop, translucent tan and dark brown fabric bulbs, green fabric stems, delicate tangled thread roots, curved brass wire taproots piercing taut white canvas, soft studio lighting, solid white background"
  ],
  [
    "nb3-177",
    "Yves Klein Desert Portal Silhouette",
    0,
    "nb3-177.webp",
    1.3333,
    "Surreal fine-art architecture film still. A single luminous cobalt blue circular doorway standing in an immense pale desert of white sand, a tiny silver human silhouette stepping through, long deep shadows, cream sky, striking minimal composition, cinematic 35mm film texture, architectural precision, Yves Klein blue against warm ivory, powerful negative space, no letters, no typography, no watermark. Original speculative creative concept."
  ],
  [
    "nb3-139",
    "Mixed-Media Pink Glass Bulb & Matchstick Flower",
    5,
    "nb3-139.webp",
    0.558,
    "sculptural mixed media flower, translucent pale pink glass bulb petals with internal black wire lattice patterns, central core of clustered metallic gold beads encircled by brown-headed matches, smooth pale wooden stem, stark white background, contemporary still life, soft diffused lighting, top-down perspective, highly detailed textures"
  ],
  [
    "nb3-113",
    "Brutalist Concrete Pillars & Flooded Steps",
    3,
    "nb3-113.webp",
    0.8054,
    "A symmetrical brutalist architectural interior features massive concrete pillars and wide steps descending into a still pool of water. Heavy square concrete columns support a low, flat ceiling scored with deep parallel grooves. Intense, diffused white light floods the background between the columns, creating a hazy, overexposed void. Wide, shallow concrete stairs stretch horizontally across the middle ground, leading down to a calm, reflective body of water filling the immediate foreground. The composition utilizes a rigid one-point perspective to emphasize stark minimalism and monumental scale. The desaturated color palette of pale grays and off-whites is textured with a pronounced, coarse film grain that softens the austere geometric lines and adds an ethereal quality to the stark environment."
  ],
  [
    "nb3-047",
    "Backlit Classic Convertible Cresting Paved Hill",
    1,
    "nb3-047.webp",
    0.558,
    "A dark classic convertible crests a paved hill head-on, dramatically silhouetted against a blown-out pale hazy sky. The cinematic telephoto composition flattens the scene into high-contrast shapes, revealing a lone driver faintly visible behind the windshield. Spindly palm trees and a curved streetlamp frame the central vehicle. A dense rounded tree anchors the far left edge, while the dark cropped profile of a large van borders the right. Grainy film texture and severe backlighting dominate."
  ],
  [
    "nb3-172",
    "Colossal Jagged Coastal Monolith & Solitary Path",
    0,
    "nb3-172.webp",
    1.0,
    "A colossal brutalist monument of soaring, vertical grey concrete slabs dominates a rugged coastal cliff. The jagged, blade-like forms taper to sharp points, with deep triangular crevices at their base emitting a warm, glowing illumination. A narrow dirt path winds through dry grass and dark rocks toward the monolith, where a tiny solitary figure emphasizes the immense scale. The grey ocean stretches to the horizon under a moody, overcast sky, creating a stark, atmospheric architectural visualization with low saturation and dramatic proportions."
  ],
  [
    "nb3-142",
    "Nested Ceramic & Frosted Glass Vessel Stacks",
    5,
    "nb3-142.webp",
    1.0,
    "Two sculptural stacks of nested ceramic and glass vessels sit against a seamless light grey backdrop. The left arrangement features a blue grooved base, a yellow hobnail-textured bowl, a navy cylindrical dish, a pale pink bowl, and a frosted translucent cup. The right stack consists of a blue grooved base, a pale lilac hobnail bowl, a glossy black dish, and a deep crimson bowl. Soft studio lighting highlights the vibrant color palette, varied textures, and interplay of glossy, matte, and frosted finishes."
  ],
  [
    "nb3-054",
    "Foggy Void Draped Coat Motion Study",
    2,
    "nb3-054.webp",
    1.7872,
    "Editorial fashion photograph, medium format. Vertical 4:5. Soft overcast studio-fog light, no visible source, flat even diffusion, near-shadowless. Three figures in motion across an empty foggy void, central figure sharp and in focus, mid-stride with a voluminous draped coat billowing and twisting around the body, oversized collar, fabric caught mid-movement; two flanking figures rendered with heavy motion/depth blur, walking away on either side, same draped minimalist silhouette. Muted color palette: dusty rose, warm taupe, faded terracotta on the central figure, cooler pale grey and stone on the blurred flanking figures, soft off-white fog throughout. Fine film grain, gentle halation, shallow depth of field isolating the central figure. Photoreal photography, not illustration, not CGI, no glossy digital render sheen. No horizon line, no ground detail, no props, no signage, no other people."
  ],
  [
    "nb3-217",
    "Black Coat & Billowing Red Fabric Against Sky",
    0,
    "nb3-217.webp",
    1.0,
    "surreal minimal photograph, figure in long black coat standing at stark white wall, bright red fabric billowing upwards replacing the head, vast pale blue sky, wispy clouds, calm turquoise sea horizon, immense negative space, stark color contrast, soft natural light"
  ],
  [
    "nb3-141",
    "Glazed Porcelain Tree Sculpture with Cobalt Foliage",
    5,
    "nb3-141.webp",
    1.0,
    "glazed porcelain tree sculpture, glossy white trunk painted with miniature blue and orange landscape motifs, textured cloud-like foliage in mint green and cobalt blue, smooth ceramic finish, macro photography, soft diffused light, shallow depth of field"
  ],
  [
    "nb3-098",
    "Sunburst Dial Steel Watch on White Geometric Plinth",
    4,
    "nb3-098.webp",
    0.558,
    "Stainless steel analog wristwatch, dark sunburst dial, metallic gold hands and hour markers, fluted silver bezel, brushed metal link bracelet with an open deployment clasp, resting diagonally on the sharp corner of a stark white geometric plinth, hard directional studio lighting, crisp dramatic drop shadow, minimalist high-end product photography, pristine aesthetic, extreme sharp focus"
  ],
  [
    "nb3-240",
    "Shattered Glass Shards Sun Portrait",
    0,
    "nb3-240.webp",
    0.75,
    "A photorealistic digital-surrealist portrait capturing a young adult Indian male from the chest up in three-quarter profile, gazing upwards towards a brilliant sunlit source. His messy, short, dark hair catches the intense sunlight, forming a radiant halo around his slim shoulders clad in a simple, dark high-collared shirt. A large, central piece of reflective, shattered glass obscures the eyes and upper nose, fragmenting the facial features with crystalline distortions. Surrounding him are numerous floating shards of reflective glass or ice, scattered in varied sizes and angles, catching and refracting the strong sunlight to create dazzling lens flares, specular highlights, and soft bokeh effects. The background is a clear, vibrant blue sky that enhances the high-key, luminous atmosphere. The composition’s vertical, medium-close-up framing places the figure slightly off-center, with the glass shards forming an ethereal, dynamic frame. The lighting’s intensity causes brilliant sun glare originating just behind or slightly above the head, intensifying the halo effect and shimmering reflections. The overall mood is ethereal and dreamlike, emphasizing reflection, fragmentation, and serene mystery, blending sharp photorealism with surreal abstraction through a crisp focus on the figure and central glass shard, softened by a gentle blur of surrounding shards and background."
  ],
  [
    "nb3-103",
    "Low-Angle Monochrome Protruding White Volume",
    3,
    "nb3-103.webp",
    1.0,
    "minimalist black and white architectural photography of a modern building, low angle, protruding white rectangular volume, large glass windows, sharp angles, dark corrugated base, pale sky"
  ],
  [
    "nb3-061",
    "MiniDV Fisheye Silver Tracksuit Under Overpass",
    2,
    "nb3-061.webp",
    0.5625,
    "Still frame from a 2000s MiniDV camcorder with a fisheye lens attachment, daytime under a concrete highway overpass. A lanky pale young man with freckles, a bleached buzzcut and ears that stick out leans right into the lens, one hand reaching to cover it, fingers huge and blurred at the frame edge. He wears futuristic wraparound sport sunglasses with a single curved silver-mirrored shield lens and a chunky sculpted matte-white frame, no logos; the mirrored lens reflects the camcorder, the cameraman's silhouette and the concrete pillars in a warped curve, with a bright sky highlight streaking across it. The fisheye bulges his baggy metallic silver nylon tracksuit jacket outward so the crinkled silver fabric and the zip fill most of the frame; his face is small, tilted down toward the lens, half cut off by the top edge. Black fisheye vignette in the corners, soft interlaced video sharpness, blown-out white sky between the pillars, slight colour bleed on the silver highlights, a skateboard lying in the dust behind him."
  ],
  [
    "nb3-072",
    "Rear-View Tailored Black Overcoat & Mirror Oval Plate",
    2,
    "nb3-072.webp",
    0.558,
    "rear view of a standing figure, long black tailored overcoat, large highly reflective metallic oval plate integrated into the upper back, bare lower legs, white mid-calf boots with black ankle ties and soles, short dark hair, seamless white studio background, avant-garde fashion photography, sharp focus, symmetrical composition, stark contrast"
  ],
  [
    "nb3-181",
    "Flowing Black Robe & Soaring Wind Scarf on Cliff",
    0,
    "nb3-181.webp",
    1.0,
    "A figure in a flowing black robe stands atop a rugged, light brown rocky outcrop, arms raised while releasing a long, sheer black scarf into the wind. The dark fabric billows dramatically to the left, its patterned edge catching the breeze, creating a fluid shape that contrasts with the jagged stone below. Shot from a low angle, the wide composition emphasizes the vast overcast sky above, filled with soft gradients of pale grey, muted blue, and faint warm ambient light near the horizon. The natural, soft illumination enhances the dynamic tension between the stationary silhouetted figure and the soaring translucent fabric."
  ],
  [
    "nb3-094",
    "Balanced Stone & Slatted Wood Tea Ritual",
    4,
    "nb3-094.webp",
    1.0,
    "monochrome minimalist still life, slatted wooden platform balanced on a large spherical stone, smooth flat river stones supporting small ceramic cups and a rounded teapot, sharp linear shadows cast onto a smooth floor, stark white wall corner background, high angle perspective, wabi-sabi aesthetic, clean sculptural composition"
  ],
  [
    "nb3-120",
    "Liminal White Tiled Pool & Arched Colonnade",
    3,
    "nb3-120.webp",
    0.558,
    "A minimalist liminal space featuring a white tiled swimming pool with still water and a metal ladder. Wide concrete stairs on the left ascend to an arched doorway. To the right, a sunlit colonnade casts harsh diagonal shadows. A central corridor of repeating white arches recedes into infinity across a polished floor. A rectangular skylight reveals a pale blue sky, illuminating the stark, dreamlike architecture rendered in monochromatic cool grays."
  ],
  [
    "nb3-200",
    "Black Sand Beach Crashing Surf & Vintage Streaks",
    0,
    "nb3-200.webp",
    0.8054,
    "A high-contrast coastal landscape distressed by heavy vintage film artifacts. Brilliant white waves crash onto a stark black sand beach near distant dark headlands under an overexposed sky. Severe vignetting, downward vertical streaks, and blooming orange and red light leaks on the right edge heavily obscure the moody ocean view."
  ],
  [
    "nb3-055",
    "Winter Funnel-Collar & Alpine Sunglasses Vogue Close-Up",
    2,
    "nb3-055.webp",
    0.75,
    "High-fashion editorial, extreme close-up. Tight crop of half the face of a striking 30-year-old female model with dark skin, framed by the high funnel collar of an ivory quilted down coat, black oval sunglasses reflecting snowy alpine peaks, snowflakes on her cheek. Natural facial asymmetry, visible pores, subtle blemishes, uneven skin tone, unretouched real skin texture; composed expression with micro-details, lips slightly parted; real fabric texture of quilted nylon. Lighting: soft overcast winter daylight, bright diffused, white bounce from snow. Color grade: muted European palette of ivory, camel, charcoal and slate grey, softly lifted blacks, natural film grain. Shot on a medium-format film camera, 100mm lens, eye level, f/2.8, face fills frame off-center, Kodak Portra 400, 3:4 vertical. Vogue editorial, high fashion, graphic, cool."
  ],
  [
    "nb3-108",
    "White Pavilion & Raked Zen Gravel Garden",
    3,
    "nb3-108.webp",
    1.0,
    "minimalist modern white rectangular pavilion, glowing warm yellow light radiating from a large window, dark reflective pool, solitary tree with white blossoms growing from a square island, meticulously raked grey gravel foreground with deep parallel lines, dark shrubs in sunken square planters, overcast gray sky, high-contrast photorealistic architectural rendering, wide-angle perspective, serene zen garden"
  ],
  [
    "nb3-194",
    "Turbulent Coastal Waves & Red-Orange Film Leaks",
    0,
    "nb3-194.webp",
    0.558,
    "Turbulent ocean waves crash against dark rugged coastal cliffs, churning into expansive bright white sea foam. Vivid red and orange light leaks bleed intensely along the high-contrast edges of the wet rocks. The wide-angle vintage film composition features a bright blue cloudy sky, heavy dark vignetting, and striking analog optical aberrations."
  ],
  [
    "nb3-089",
    "Brushed Brass Platter on Glass Plinth Macro",
    4,
    "nb3-089.webp",
    1.0,
    "top-down macro shot of a minimalist industrial device, large brushed brass circular platter with radial light reflections, matte black square base, thick transparent glass plinth with a subtle green edge tint, small white circular button featuring a grid of micro-perforations recessed in the bottom left corner, flat matte off-white background, soft diffused studio lighting, clean geometric composition, sleek modern product photography"
  ],
  [
    "nb3-102",
    "Stark Black & White Corrugated Architecture",
    3,
    "nb3-102.webp",
    1.0,
    "A stark, black-and-white architectural composition defined by strict geometric intersections. A vertically corrugated matte black wall on the left meets a smooth white background plane. Above, a cantilevered white rectangular volume projects outward, showcasing a large square window reflecting a pale, overcast sky. The ground consists of uniform, fine gray gravel. Soft, diffused lighting emphasizes the high-contrast textures of ribbed siding, flat stucco, and rough stones."
  ],
  [
    "nb3-112",
    "White Concrete Pyramid Amid Golden Sand Dunes",
    3,
    "nb3-112.webp",
    0.667,
    "An asymmetrical white concrete pyramid structure stands isolated amid undulating golden sand dunes under a pale sky. The minimalist building features a recessed glass entrance and shallow stairs connecting to a circular grey plaza. Bright daylight highlights sharp geometric shadows, contrasting stark architectural lines against the organic sweeping curves of the vast desert landscape."
  ],
  [
    "nb3-134",
    "Wabi-Sabi Stone Panel Room & Ceramic Bench",
    3,
    "nb3-134.webp",
    0.558,
    "A tranquil minimalist interior bathed in natural light, featuring a floor of staggered rectangular beige stone tiles. A low wooden bench sits against a wall of vertically grained stone panels, holding a rustic brown ceramic vase with dry stems, a grey stone bowl, and a fringed taupe blanket cascading to the floor. To the left, a sheer off-white curtain hangs gracefully beside a textured plaster wall. A sharp diagonal sunbeam casts dramatic shadows across the space, highlighting the rich organic textures and monochromatic wabi-sabi aesthetic characteristic of high-end architectural photography."
  ],
  [
    "nb3-201",
    "Blinding Amber Sphere Detonation POV",
    0,
    "nb3-201.webp",
    1.7797,
    "Cinematic still. A gold sphere of light expands outward in all directions, filling the entire frame with blinding amber radiance — the full expression of real power unleashed. Everything else consumed by it. No contained edges. Shot from within the expansion. No text, no logos."
  ],
  [
    "nb3-144",
    "Hazy Golden Hour Coastal Cliffs & Sea Mist",
    5,
    "nb3-144.webp",
    1.0,
    "Steep, rugged earth-toned cliffs stretch into a hazy distance along a sandy shoreline as rolling ocean waves crash gently in the foreground. A low layer of sea mist hugs the jagged cliff bases beneath a pale blue sky transitioning to warm yellow, crossed by two diagonal white contrails. The coastal landscape features a 35mm film photography aesthetic with soft golden hour lighting, a subtle vignette, and textured film grain."
  ],
  [
    "nb3-007",
    "Golden-Hour Isolated Cloud Mattress Surreal Portrait",
    1,
    "nb3-007.webp",
    0.75,
    "Elevated three-quarter angle, a young woman curled asleep on a single rumpled mattress with a pillow and white blanket, resting on one isolated puffy cloud at golden hour, the mattress sinking softly into the cloud with wisps curling over the blanket, her body settled in, open pastel sky around. Face partly seen. Pale blue and white striped tee over cream long-sleeve, pink panelled midi skirt, black ankle boots, dark patterned tights. Warm low sunset light bathes her skin, hair, clothes, blanket, and the cloud in the same glow. old iphone camera, muted desaturated faded warm pastels, dreamy ethereal, photorealistic, she is truly on the cloud, no compositing."
  ],
  [
    "nb3-266",
    "Heavily Shattered Glass Overlay Fracture Web",
    0,
    "nb3-266.webp",
    0.558,
    "A curled ribbon resting on a flat surface surrounded by wispy, smoke-like tendrils, captured behind a pane of heavily shattered glass. The warm, high-contrast monochrome composition is fractured by a dense web of crack lines radiating from a central impact point, splintering the underlying scene into jagged, slightly offset geometric shards. The sharp, erratic fault lines of the broken glass sharply intersect and disjoint the smooth loops of the ribbon and the soft gradients of the smoke, breaking the visual continuity of their forms. Fine surface scratches, scuffs, and a bright, washed-out light flare bleeding from the top right corner emphasize the physical texture of the damaged transparent overlay, resulting in a highly textured, fragmented black-and-white visual."
  ],
  [
    "nb3-100",
    "Top-Down Architectural Japanese Ryokan Tatami Room",
    3,
    "nb3-100.webp",
    1.7872,
    "New photorealistic 16:9 interior photograph. Directly overhead Japanese inn room, precise true top-down floor plan. Crisp natural image, accurate warm sunlight through the window on the far left; realistic finely woven tatami and wood grain. Two small wooden legless chairs with cream pale seat cushions face the small wood table between them, two narrow shoji panels, two queen beds with white linen duvets, square Japanese lantern, shallow wood-lined tokonoma recess with tiny vase and white flowers, and ten equal 2:1 tatami mats edged in narrow dark binding. Photorealistic warm daylight, no people. No labels, no text."
  ],
  [
    "nb3-122",
    "Floating Concrete Stair Above Circular Floor Pool",
    3,
    "nb3-122.webp",
    0.8054,
    "minimalist interior architecture, floating straight concrete staircase descending through a circular ceiling cutout, steps terminating just above a perfectly circular inset floor pool, still pale blue water, brutalist textured concrete walls, smooth off-white plaster finishes, warm glowing doorway in the background left, soft diffuse daylight, gentle shadows, serene surreal spatial design, high-end architectural photography, muted neutral tones"
  ],
  [
    "nb3-218",
    "Mountain Peak Emitting Glowing Amber Smoke Ribbons",
    0,
    "nb3-218.webp",
    1.0,
    "A solid, deeply shadowed silhouette of a single mountain peak fills the lower section of the frame, emitting a massive plume of smoke that rises to completely fill the upper half. The peak is rendered as a dark, heavy form with soft, blurred edges, contrasting with the smoke which is depicted as fluid, sweeping ribbons of glowing amber and vibrant orange light. These long-exposure, wavy light trails create intense, radiating streaks that weave through the hazy atmosphere. The entire composition is immersed in a vintage, ethereal aesthetic defined by a warm, monochromatic sepia color palette, heavy, coarse film grain, and a textured, fibrous paper quality. A soft, luminous aura emanates from the bright trails of the smoke, fading gently into a gradient background that shifts from pale, warm beige in the center to murky, heavily textured dark brown shadows at the outer edges."
  ],
  [
    "nb3-130",
    "Modernist Hi-Fi Listening Room",
    3,
    "nb3-130.webp",
    0.558,
    "minimalist modernist interior, large sculptural audio speaker suspended from a gridded metal ceiling by thin wires, rectangular light beige body with curved acoustic baffles, wall-mounted cabinet housing sleek silver stereo components, framed abstract blue and green art leaning against a textured off-white wall, dark cubic subwoofers on a light mosaic tile floor, vertical blinds filtering soft natural light, cylindrical overhead track lights, vintage architectural photography, muted desaturated tones, soft lighting, film grain"
  ],
  [
    "nb3-020",
    "Sunlit Angel Casting Devil Shadow",
    1,
    "nb3-020.webp",
    1.7797,
    "A photorealistic cinematic film still in a bright, empty old stone hallway in the late afternoon. In the lower right of the frame stands a graceful woman of about 30, dressed like an angel: a long, flowing white dress, soft white feathered wings on her back, a thin golden halo floating above her loose wavy hair. She stands perfectly still with her hands gently clasped in front of her, eyes softly closed, a calm, serene, innocent smile on her face. One strong, low beam of warm sunlight from a window on the right throws her shadow far to the left, onto a large, bare, pale stone wall that fills the left two-thirds of the frame. There, her shadow is huge and is a devil: two curved horns rise from her head, a long thin tail ending in a sharp arrow point curls behind her, and she stands with one hand on her hip and the other raising a tall three-pronged pitchfork, her head thrown back as if laughing. Warm golden light, dust drifting in the light beam, deep crisp shadow edges, natural colours, subtle 35mm film grain. No text, no logos."
  ],
  [
    "nb3-169",
    "Billowing Beige Overcoat Above Hazy Ocean",
    0,
    "nb3-169.webp",
    0.558,
    "A solitary figure in profile stands atop a dark earth mound against a vast, hazy ocean. Wearing a flowing beige overcoat billowing in the wind, loose trousers, and sneakers, the person casts a long shadow down the left ridge. A minimalist, extreme wide-angle composition emphasizes immense scale and negative space, as a pale golden-sepia sky melts into the calm sea. Soft atmospheric lighting bathes the serene, cinematic scene in a warm, monochromatic glow."
  ],
  [
    "nb3-075",
    "Mid-Stride Flowing Black Overcoat Ghosting",
    2,
    "nb3-075.webp",
    0.558,
    "dynamic fashion portrait of a Black man in mid-stride, heavy intentional motion blur, long exposure ghosting effect creating a smeared silhouette, flowing black overcoat with beige lining billowing outward, wide-leg beige trousers, stark white studio background, soft diffused lighting"
  ],
  [
    "nb3-093",
    "Backlit Clay Vessel Tea Pouring Diptych",
    4,
    "nb3-093.webp",
    0.8054,
    "diptych, backlit hand pouring steaming liquid from rustic clay vessel into white cups, swirling steam, minimalist blue and white containers balancing on rough stones and concrete blocks, smooth neutral studio background, wabi-sabi aesthetic"
  ],
  [
    "nb3-186",
    "War Elephant Foot Desert Impact",
    0,
    "nb3-186.webp",
    0.558,
    "Extreme close-up of a giant war elephant's foot stomping into desert sand, dust particles flying up, dramatic realistic cinematic lighting, ancient Arabian desert, photorealistic, epic scale, no people visible, no violence"
  ],
  [
    "nb3-114",
    "Cantilevered Glass Pavilion Enclosing Earthen Domes",
    3,
    "nb3-114.webp",
    1.0,
    "A modern pavilion enclosing organic, sand-colored earthen domes within rigid floor-to-ceiling glass walls under a flat cantilevered roof. A foreground reflecting pool mirrors the warm, illuminated interior against a hazy, softly lit landscape in a photorealistic architectural rendering style."
  ],
  [
    "nb3-118",
    "Sand-Buried Concrete Cube With Amber Glow",
    3,
    "nb3-118.webp",
    0.558,
    "brutalist concrete cube partially buried in massive mounds of pale sand, large glass windows glowing with intense warm amber light, silhouettes of tall reeds visible inside, desolate landscape of heavily rippled grey sand, thick cold mist obscuring the horizon, surreal atmospheric photography, stark contrast between cyan fog and glowing orange interior, minimalist architecture enveloped by nature, highly detailed textures"
  ],
  [
    "nb3-216",
    "Volcanic Ash Lightning & Lava Eruption",
    0,
    "nb3-216.webp",
    0.5625,
    "As dusk kisses the horizon, a monumental volcano unleashes a furious torrent of molten lava, rivers of fire glimmering with incandescent HDR brilliance. The expansive scene unfolds from a sweeping aerial vantage point, where billowing ash clouds churn violently, alive with branching forks of angry lightning that slice through shadowed smoke and swirling particulate matter. Jagged volcanic rocks and glowing embers arc gracefully through the turbulent air, their fierce trajectories frozen mid-flight against a dimming sky. Dim twilight cascades over rugged terrain, the coarse textures of molten rock and dense ash rendered in ultra-detailed relief, every grain and flicker sharply articulated. The vast panorama pulses with elemental fury and majestic scale, composed with awe-inspiring breadth and cinematic grandeur reminiscent of an IMAX spectacle, capturing nature’s raw and haunting power in evocative deep amber and smoky charcoal hues."
  ],
  [
    "nb3-157",
    "Solitary Heron Reflected in Mist-Filled River",
    5,
    "nb3-157.webp",
    0.558,
    "A lone heron stands motionless in a calm, misty river under soft, diffused light. Dense fog envelops the scene, reducing the landscape to atmospheric silhouettes. Flanking the glassy water are dark, bare trees fading softly into the haze, their spindly branches reflecting perfectly on the smooth surface alongside the bird's slender profile. The ethereal color palette features muted sepia, pale pinkish-gray, and soft brown tones, resulting in a minimalist, deeply tranquil, and moody landscape photograph with striking atmospheric perspective."
  ],
  [
    "nb3-126",
    "Olive Mid-Century Lounge Chair in Adobe Room",
    3,
    "nb3-126.webp",
    0.667,
    "An olive green mid-century lounge chair and ottoman sit inside a warm room with textured peach adobe walls. Recessed shelves hold a vintage stereo beside a silver floor lamp. Sunlight from a curtained window bathes a potted jade plant on a wooden stump, evoking a cozy Southwestern interior captured on warm analog film."
  ],
  [
    "nb3-206",
    "Violent Volcanic Island Eruption Amidst Turbulent Sea",
    0,
    "nb3-206.webp",
    0.667,
    "A massive volcano erupts violently from a small rocky island amidst a turbulent ocean. Glowing bright orange lava cascades down the dark, jagged slopes of the mountain. A colossal, dense plume of thick gray and brown ash billows upward from the fiery caldera, dominating the sky and merging with heavy clouds. The surrounding deep teal water features aggressive white-capped waves crashing against the island base and dark foreground rocks. A dramatic, warm golden-sepia light bathes the scene, reflecting intensely off the churning water to create a cinematic contrast between the fiery eruption and the violent sea."
  ],
  [
    "nb3-099",
    "Thermal-Glow Folded Blazer on Glass Cube",
    4,
    "nb3-099.webp",
    0.667,
    "A neatly folded blazer resting atop a clear geometric cube, rendered in a heavily blurred, airbrushed aesthetic with extreme analog grain and a thermal-like color palette. The blazer forms a dense, dark silhouette in the center, its structure dissolved into soft, vaporous edges surrounded by a vibrant, radiating burnt orange and fiery amber glow. The transparent cube beneath appears as a hazy, ethereal form, its surfaces defined by diffused gradients of icy pale blue and muted cyan rather than sharp lines. The entire composition features a lo-fi, dreamlike atmosphere with blooming highlights, deep noisy shadows, and misty transitions. The background is a dense, out-of-focus wash of dusty teal and soft off-white, seamlessly blending into the glowing orange aura of the central elements through spray-paint-like, stippled noise textures."
  ],
  [
    "nb3-033",
    "Boy Walking Through Frozen Samurai Battle",
    1,
    "nb3-033.webp",
    1.7797,
    "A breathtaking low-angle, wide anamorphic tracking shot inside a massive feudal Japanese samurai battlefield that has suddenly stopped in time. Two enormous opposing armies of armored samurai warriors with katanas are frozen mid-charge moments before colliding. In the narrow corridor between them, a small 8-year-old Japanese boy in a slightly oversized indigo kimono and sandals casually walks forward holding a small red Japanese paper pinwheel, completely calm and unbothered. Late-afternoon golden sunlight breaking through overcast skies, subtle ground dust, ARRI Alexa 65 with 28mm anamorphic lens, extreme live-action historical fantasy photorealism, no text, no watermark."
  ],
  [
    "nb3-053",
    "Avant-Garde Chiaroscuro Courtyard & 2D Architectural Ink Overlay",
    2,
    "nb3-053.webp",
    0.8,
    "Avant-garde dark editorial high-fashion photograph outdoors, medium-full shot, extreme low-key chiaroscuro. A model with a sharply defined, photorealistic human face stands in a stark, atmospheric outdoor courtyard surrounded by imposing vaulted arches and monumental stone facades. Overhead spotlighting hits her face and a breathtaking avant-garde couture creation: an asymmetrical floor-sweeping sculptural cape-dress crafted from heavy pleated silver-black organza, intricate hand-beaded embroidery, and a dramatic high-neck ruffled collar, with a sleek architectural headpiece leaving her face completely visible. The sweeping hem and lower silhouette break off via rough painterly brushstrokes into clean, graphic 2D white-and-silver ink outlines on the pitch-black ground. The surrounding monumental arches, columns, and building contours exist as razor-sharp 2D architectural line drawings floating in deep black shadow. Pure blacks, luxury campaign aesthetic, no text, 4:5 vertical."
  ],
  [
    "nb3-207",
    "Sumi-e Ink Wash Katana Draw",
    0,
    "nb3-207.webp",
    0.75,
    "A weathered middle-aged samurai with a topknot and stubble beard, intense scarred face, drawing his katana, kimono and hakama, dynamic three-quarter pose. Original sumi-e ink wash painting on plain off-white rice paper. Expressive dry-brush strokes, black ink with splatters and drips. Highly realistic, detailed faces with fine brushwork. Loose brush edges dissolving into the white paper, generous empty white negative space. No text, no letters, no watermark, no signature, no seal stamp, no frame. One bold red brush accent."
  ],
  [
    "nb3-261",
    "Sumi-e Ink Wash Car Explosion & Shrapnel",
    0,
    "nb3-261.webp",
    0.558,
    "A car exploding amidst airborne debris, rendered in the minimalist, monochromatic aesthetic of a traditional sumi-e ink wash painting. The disintegrating vehicle forms the central mass, constructed from deep, concentrated black ink with heavy, expressive brushstrokes. Expanding outward, the explosive force is captured through soft, translucent charcoal-grey washes and wet-on-wet ink bleeding that emulate billowing smoke and concussive energy. Shrapnel and flying fragments are depicted as swift, jagged dry brush marks, delicate tapering wispy lines, and scattered ink drops radiating outward into expansive negative space. The composition is set against a warm, off-white textured paper background, utilizing stark tonal contrast, dynamic gestural sweeps, and fluid gradients of pure black and grey ink to convey violent kinetic energy through classical brushwork techniques."
  ],
  [
    "nb3-085",
    "Matte Black Espresso Machine with Walnut Portafilter",
    4,
    "nb3-085.webp",
    1.0,
    "matte black espresso machine side profile, dark walnut portafilter handle extending left, circular dial, downward steam wand, silver edge trim, dramatic low-key studio lighting, pitch black background, sleek minimalist industrial design, macro product photography"
  ],
  [
    "nb3-092",
    "Dual Glass Vacuum Tubes in Amplifier Chassis",
    4,
    "nb3-092.webp",
    1.0,
    "A close-up of two clear glass vacuum tubes inside a sleek amplifier chassis. The tubes feature complex metal internals, silver bases, and red accent rings, resting on a textured matte black surface behind a glass pane. A polished chrome side panel with square perforations flanks the right, revealing warm wood paneling underneath. Reflective metallic edges catch detailed grid reflections. Studio lighting highlights the curved glass and sharp metallic textures, shot with a shallow depth of field focused on the foremost tube."
  ],
  [
    "nb3-091",
    "Faceted Ruby-Red Audio Indicator Light Macro",
    4,
    "nb3-091.webp",
    0.558,
    "An extreme close-up of a brightly glowing, faceted ruby-red indicator light on a metallic audio control panel. The jewel-like plastic dome sits within a polished silver bezel. A diagonal row of cylindrical black control knobs extends to the left, rapidly fading into a heavy optical blur. The faceplate, accented by a thin teal horizontal stripe, is recessed into a dark, textured enclosure with slightly frayed edges. The background dissolves into a soft bokeh of warm earth tones. Macro photography with an extremely shallow depth of field isolates the illuminated red light in sharp focus, creating a moody, cinematic atmosphere with a nostalgic analog aesthetic."
  ],
  [
    "nb3-081",
    "Hexagonal Glass Flacon with Ribbed Copper Neck",
    4,
    "nb3-081.webp",
    0.667,
    "A luxurious hexagonal glass flacon filled with luminous golden liquid features a tall, ribbed copper neck and a clear pyramid glass stopper. Set in sharp focus against a dark, softly blurred background with warm, metallic architectural curves, the scene exemplifies high-end commercial product photography. The dramatic lighting creates rich surface reflections and smooth bokeh."
  ],
  [
    "nb3-096",
    "Deep Blue Square-Grid Watch Dial Macro",
    4,
    "nb3-096.webp",
    1.0,
    "Macro photograph of a luxury watch face. The deep blue dial features a raised geometric square grid. Polished gold hands radiate from a central pinion toward gold baton markers. A thick golden bezel frames the composition. Extreme shallow depth of field blurs the outer edges into soft bokeh, focusing sharply on the central micro-textures under warm, radiant light."
  ],
  [
    "nb3-082",
    "Navy & Tan Leather Cases Still Life",
    4,
    "nb3-082.webp",
    0.558,
    "contemporary still life, navy blue and tan leather carrying cases, clear acrylic box holding a dark bottle, glass bottles with amber and pale liquids, circular geometric props split into yellow and silver halves, grey stone surfaces, dramatic directional lighting, sharp shadows, high-end product photography"
  ],
  [
    "nb3-132",
    "Marble Counter Fern Vase & Diagonal Sunlight",
    3,
    "nb3-132.webp",
    1.0,
    "Dark vase with draping ferns on marble counter, dramatic diagonal sunlight and sharp shadows on warm beige walls, modern wooden chair, serene minimalist interior"
  ],
  [
    "nb3-127",
    "Sunken Conversation Pit & Glass Blocks",
    3,
    "nb3-127.webp",
    0.667,
    "sunken modern living room, built-in L-shaped tan sofa, tall white column, tall windows with blinds, vertical glass blocks, curved white fireplace, strong diagonal golden sunlight casting deep shadows, warm earthy tones, vintage architectural photography"
  ],
  [
    "nb3-133",
    "Monumental Stone Blocks & Solitary Wooden Chair",
    3,
    "nb3-133.webp",
    1.0,
    "minimalist architectural interior, monumental walls of smooth beige stone blocks, wide stone tile floor, deep dark vertical crevices between imposing pillars, solitary dark geometric wooden chair in the lower right, soft diffused lighting, stark empty atmosphere, brutalist design, warm grey monochromatic palette, photorealistic rendering"
  ],
  [
    "nb3-137",
    "Monolithic Stone Counter & Botanical Shadows",
    3,
    "nb3-137.webp",
    0.558,
    "monolithic textured beige stone counter in a minimalist room, glass carafe and spherical vases, earthy paneled plaster walls, floor-to-ceiling glass window on right, dramatic diagonal sunlight, sharp botanical shadows on a smooth concrete floor, deep chiaroscuro lighting, serene wabi-sabi aesthetic"
  ],
  [
    "nb3-119",
    "Floating Glass Cube Pavilion at Starry Night",
    3,
    "nb3-119.webp",
    1.0,
    "A minimalist glass pavilion floats on a dark pool under a starry night sky. The illuminated cube structure features transparent walls and angled exterior glass panels projecting outward. Soft warm light highlights solid geometric white forms inside. The building perfectly reflects in the calm water, flanked by two square illuminated underwater lights. Silhouetted trees line the horizon against a faint warm atmospheric glow. The composition is highly symmetrical."
  ],
  [
    "nb3-116",
    "Golden-Hour Staircase Behind Pebbled Frosted Glass",
    3,
    "nb3-116.webp",
    0.558,
    "A multi-level building structure featuring an ascending left-side staircase, two rectangular doorways, and a foreground pool of water, viewed entirely through a prominent pane of heavily textured, pebbled frosted glass. The thick, dimpled glass surface heavily distorts the architectural elements, transforming the distinct lines of the building, stairs, and doorways into soft, out-of-focus, and impressionistic geometric forms. Diffused golden-hour backlighting blooms intensely through the stippled texture, turning the clear sky into a luminous, glowing gradient of bright white and soft yellow. A high-contrast color palette dominates the composition, with warm amber and glowing gold highlights illuminating the structure's facade, set against deep, rich teal and aqua shadows within the doorways and the foreground pool. The staircase registers as a blurred, ascending diagonal band on the left, while the pool of water below forms a swirling mass of refracted cyan and dark blue light. The optical distortion of the pebbled glass flattens the depth of field, rendering the entire scene as a highly tactile, glowing mosaic of refracted light and vibrant color."
  ],
  [
    "nb3-005",
    "Parisian Salon Giant Octopus Hairdresser Cinema Still",
    1,
    "nb3-005.webp",
    1.7797,
    "Cinematic photorealistic image of a giant octopus working as a professional hairdresser in an elegant, upscale Parisian salon. The octopus is a large, anatomically realistic reddish-brown creature with a glossy rounded mantle, expressive intelligent eyes, detailed suction cups, and exactly eight long tentacles. It wears a tailored black stylist apron with a small embroidered salon logo. The client is an elegant middle-aged woman with fair skin and auburn hair, wearing a cream salon cape and pearl earrings. Each of the octopus’s eight tentacles is actively holding or using salon tools on the same client: scissors, curling iron, hair dryer, spray bottle, comb, round brush, hair clips, and rollers. Shot on Canon EOS R5 with a 35mm lens at f/2.0, medium-wide shot, eye-level angle, shallow depth of field. Deadpan, awkward, cinematic, funny, and sophisticated mood, warm color grading, hyperrealistic."
  ],
  [
    "nb3-010",
    "Storybook Night with Sleeping Cats",
    1,
    "nb3-010.webp",
    1.7797,
    "Warm, cozy cinematic photograph of a cluttered, homey living room at night, lit by a single fringed table lamp and a soft fire. A sweet elderly woman in a fluffy pink bathrobe, curlers and reading glasses sits in an overstuffed floral armchair, reading aloud from a storybook with tender, theatrical devotion. Cats are everywhere around her: on her lap, draped over the back of the chair, curled on the rug, piled on the ottoman, stuffed into a laundry basket, a dozen cats of every colour, all fast asleep or completely ignoring her. Only one fat orange tabby sits upright on the armrest, wide awake, leaning in to stare at the pages with intense, serious interest. Shot on 35mm film, warm golden lamplight, natural grain, soft and cinematic. No text, letters or logos anywhere."
  ],
  [
    "nb3-022",
    "Penguin Emperor Napoleonic Camp",
    1,
    "nb3-022.webp",
    1.7797,
    "Cinematic film still, photorealistic, a grand Napoleonic-era European military camp in a world ruled by animals. There are no human emperors. The only emperor is a real majestic emperor penguin standing proudly on a small wooden military command platform wearing a perfectly tailored historical French imperial military coat, a miniature black bicorne hat and a ceremonial red sash. Beside the penguin, a nervous middle-aged human military officer wearing authentic early nineteenth-century French uniform kneels awkwardly while holding an enormous black parasol above the penguin's head, protecting it from the bright sunlight. Rows of human soldiers stand at attention in the background. The penguin emperor looks forward with a calm, commanding, slightly arrogant expression. No text, no letters, no logos. Composition: the emperor penguin elevated dead center and the kneeling human officer holding the parasol clearly visible beside it. Lighting: dramatic soft European morning sunlight with subtle battlefield haze. 50mm lens, cinematic low-angle perspective, shallow depth of field. Crisp detail, sharp focus, high dynamic range, clean image, shot on ARRI Alexa 65 large format, 16:9."
  ],
  [
    "nb3-031",
    "Housekeeper Making Cantilevered Cliff Bed",
    1,
    "nb3-031.webp",
    1.7797,
    "An ordinary household chore done in the most extreme conditions imaginable: a hotel housekeeper making the bed on a sheer granite wall, a thousand metres above the valley. Shot from the side and slightly above on a 35mm lens, an enormous vertical face of pale golden granite fills the frame, and hanging from it on two ropes is a small climbers' platform with a perfectly made white bed on it. A woman in her forties in a classic black housekeeping dress with a white collar and a white apron, her hair pinned up, a red climbing harness strapped over the uniform, leans out from the wall, seen in profile, looking only at the bed and tucking in the corner of the sheet with calm, practised hands. Beside her, her housekeeping cart hangs from its own rope stacked with folded white towels, small soaps and a spray bottle, with a towel swan on the pillow. Morning sun rakes across the rock, valley floor a thin green line far below, single frame, no text."
  ],
  [
    "nb3-036",
    "Scarecrow Conducting Bow-Tie Crow Choir",
    1,
    "nb3-036.webp",
    1.7797,
    "Wide cinematic shot of a golden wheat field at sunset. A weathered scarecrow with a stitched burlap face, a battered straw hat, a patched tweed jacket and straw poking out of his sleeves has climbed down from his post and stands on an upturned wooden crate in the left foreground, seen from behind at a three-quarter angle. He raises both arms high in a passionate conducting gesture, a thin twig baton in one hand. Facing him, dozens of glossy black crows stand in neat, evenly spaced rows on three tiers of stacked hay bales, like a church choir on risers, each wearing a tiny red bow tie, beaks wide open, singing together with heads raised. Next to him, his empty wooden post stands abandoned, loose ropes hanging from the crossbar. Behind the choir, at the edge of the wheat, an old farmer has dropped his pitchfork and stands frozen, hat clutched to his chest, mouth open. Warm golden backlight, sun flare, glowing dust in the air, long soft shadows, 35mm lens, shallow depth of field, photorealistic, cinematic color grade."
  ],
  [
    "nb3-002",
    "Western Desert Bank Robbers & Stubborn Donkey Still",
    1,
    "nb3-002.webp",
    1.7797,
    "A breathtaking cinematic western movie still of two heavily armed-looking but completely exhausted bank robbers escaping across a vast dusty desert on a single tiny stubborn donkey. Both wear expensive black suits, ski masks and carry oversized duffel bags filled with stolen cash. One is desperately pulling the donkey's reins while the other looks back in panic at a police helicopter approaching in the enormous distant sky. The donkey has stopped completely and refuses to move. Monumental landscape, dramatic sunset, epic scale, anamorphic cinematography, atmospheric dust, ultra-realistic animal anatomy, award-winning film composition, subtle dark humor."
  ],
  [
    "nb3-029",
    "Sunset Painters on Crooked Cloud Ladders",
    1,
    "nb3-029.webp",
    1.7797,
    "Ultra-realistic cinematic photograph, shot on ARRI Alexa 65 with a 35mm anamorphic lens, of a weathered crew of eight sunset painters working at the edge of the sky at golden hour. Tall, improbably crooked wooden and steel extension ladders lean against a vast wall of towering cumulus clouds. The painters wear paint-splattered canvas overalls, leather tool belts, safety harnesses and worn cloth caps, rolling molten orange, magenta and deep violet paint across the sky while thick glowing paint drips down the clouds. In the foreground, a tired foreman checks a brass pocket watch while a young apprentice freezes after smearing a green stripe on the horizon. Volumetric god rays, subtle 35mm film grain, behind-the-scenes documentary realism, no text."
  ],
  [
    "nb3-074",
    "Long-Exposure Motion Blur Suit & Camel Knit",
    2,
    "nb3-074.webp",
    0.558,
    "abstract portrait of a Black man, heavy motion blur obscuring facial features, dark navy suit, crisp white shirt, camel sweater draped and tied over shoulders, ethereal dreamlike atmosphere, warm diffused lighting, bright golden light leak, long exposure"
  ],
  [
    "nb3-073",
    "Oversized Pinstripe Coat Against Limestone Cliff",
    2,
    "nb3-073.webp",
    0.667,
    "An editorial fashion portrait of a pale-skinned woman with tousled red hair standing against a textured limestone cliff. She wears an oversized black pinstripe coat draped over a brown knit sweater and cream trousers. Soft natural daylight illuminates the earthy palette."
  ],
  [
    "nb3-078",
    "Houndstooth Overcoat & Cable-Knit Collar Close-Up",
    2,
    "nb3-078.webp",
    0.8054,
    "A close-up studio portrait of a rugged man pulling the collar of a textured overcoat around his face. The man has short brown hair, light stubble, and piercing eyes gazing off-camera. Both hands grip the lapels of a brown houndstooth jacket worn over a chunky cream cable-knit sweater. Set against a seamless dark grey backdrop, the editorial fashion photograph utilizes a medium-telephoto lens and sharp focus. D ramatic directional lighting highlights the rich fabric textures and facial contours, casting moody shadows that enhance a muted palette of earthy browns, creams, and greys."
  ]
];

export const NANO_BANANA_3_TEMPLATE_ENTRIES: readonly ModelHubTemplateEntry[] = ROWS.map(
  ([id, title, tagIndex, file, aspectRatio, prompt]) => ({
    id,
    title,
    tag: TAGS[tagIndex],
    poster: CDN + file,
    aspectRatio,
    prompt,
  }),
);

export function buildNanoBanana3ShowcaseCases(destination: StudioDestination): HubShowcaseCase[] {
  return NANO_BANANA_3_TEMPLATE_ENTRIES.map(entry => ({
    ...entry,
    destination,
  }));
}
