/* Real-time AI-integrated spell checker, Spacebar autocorrect, red underlines & Windows 11 Notepad "Spelling" submenu */
(() => {
  "use strict";

  if (typeof window === "undefined" || typeof document === "undefined") return;
  if (typeof document.createElement !== "function" || typeof document.addEventListener !== "function") return;

  const STORAGE_KEY = "ai_songwriter_spellcheck_enabled_v1";
  let spellEnabled = true;
  try {
    spellEnabled = window.localStorage?.getItem(STORAGE_KEY) !== "false";
  } catch {
    spellEnabled = true;
  }

  const RAW_EXACT_WORDS = `
a about above across act active actual actually add added adding addition address adjust advance affair after again against age agency agent ago agree ahead air album alike alive all allow almost alone along already also although always am amazing ambition amid among amount an ancient and angel anger angle angry animal anniversary another answer any anybody anyone anything anyway anywhere apart apologize appeal appear apple apply approach april arch archive are area argue arise arm arms army around arrange arrangement arrest arrive art article artist as ash ashes ask asleep aspect assert assess assign assist assume assure at atmosphere attach attack attempt attend attention attitude attract audience august aunt authentic author auto autumn available avenue average avoid awake award aware away awesome awful awhile
back background bad badly bag balance ball balloon band bang bank bar bare barely bark barrel base baseball basic basically basis basket bass bath battle be beach beam bean bear beard beast beat beautiful beauty became because become bed bedroom been before began begin beginning begun behavior behind being belief believe bell belong below belt bench bend beneath benefit beside besides best bet better between beyond bicycle big bike bill billion bind bird birth bit bite bitter black blade blame blank blanket blast bleed blend bless blew blind blink bliss block blond blood bloom blossom blow blue bluff blur blurred blurry board boast boat body boil bold bomb bond bone book boom boost boot border bore born borrow boss both bother bottle bottom bought bounce bound boundary bow bowl box boy brain branch brand brass brave bread break breakfast breath breathe breathless breeze brick bridge brief briefly bright brilliant bring broad broke broken bronze brother brought brown brush bubble buck bucket bud buddy budget build building built bulb bulk bullet bump bunch bundle burden burn burned burning burst bury bus bush business busy but butter butterfly button buy buyer buzz by
cab cabin cable cafe cage cake calculate call calm came camera camp campaign can canal cancel candle candy cannot canvas cap capable capacity capital captain capture car carbon card care career careful carefully careless cargo carpet carry cart carve case cash cast castle casual cat catch category cause cautious cave cease ceiling celebrate celebrity cell cellar cement center central century ceremony certain certainly chain chair challenge chamber champagne champion chance change channel chant chaos chapter character charge charity charm chart chase cheap cheat check cheek cheer cheerful cheese chef chemical chest chew chick chicken chief child childhood children chill chilly chimney chin china chip choice choir choke choose chop chord chorus chose chosen chrome church cigarette cinema circle circumstance cite citizen city civil claim clap clarify clarity clash class classic classical classroom claw clay clean clear clearly clerk clever click client cliff climate climb cling clinic clip clock close closed closely closer closest closet cloth clothes clothing cloud cloudy clown club clue cluster clutch coach coal coast coat code coffee coil coin cold collapse collar collect collection college colony color column comb combine come comedy comfort comfortable command comment commercial commit committee common communicate community company compare compete competition complain complete completely complex component compose composer composition compound compress compressor concept concern concert conclude concrete condition conduct conference confess confident confirm conflict confuse confusion connect connection conquer conscious consequence consider consist consistent console constant constantly construct consult consumer contact contain contemporary content contest context continue continuous contract contrast contribute control controversy convenient convention conversation convert convince cook cookie cool cope copper copy copyright cord core corn corner corporate correct correctly cost cottage cotton could couldn't count counter country couple courage course court cousin cover cow cowboy crack cracked cradle craft crash crate crave crawl crazy cream create creation creative creator creature credit creek creep crept crew crib cricket cried cries crime criminal crisis crisp critic critical criticize crop cross crowd crowded crown crucial crude cruel cruise crumb crumble crush cry crystal cub cube cue cuff cult cultural culture cup cupboard curb cure curiosity curious current currently curry curse curtain curve cushion custom customer cut cute cycle
dad daddy daily dairy dam damage damp dance dancer dancing danger dangerous dare dark darken darkness darling dash data date daughter dawn day dead deadline deadly deal dealer dear death debate debt decade decay decide decision deck declare decline decorate decrease dedicate deep deeply defeat defend defense define definitely definition degree delay delete deliberate delicate delicious delight deliver delivery demand democracy demonstrate denial dense dent deny depart department depend dependent deposit depress depth derive describe description desert deserve design designer desire desk desperate despite destroy destruction detail detect determine develop device devil devote dialogue diamond diary dice dictate did didn't die diet differ difference different differently difficult difficulty dig digital dignity dim dime dimension diminish dine dinner dip direct direction directly director dirt dirty disagree disappear disappoint disaster disc discipline disclose discount discover discovery discuss discussion disease dish disk dismiss display dispute distance distant distinct distract distribute district disturb dive diverse divide divine division divorce dizzy do dock doctor document does doesn't dog doll dollar dolphin domain domestic dominant dominate done donkey don't doom door doorway dose dot double doubt dough dove down downstairs downtown dozen draft drag dragon drain drama dramatic dramatically drank draw drawer drawing drawn dread dream dreamer dreamy dress dried drift drill drink drinking drip drive driver driveway drop dropped drown drug drum drummer drunk dry duck due dug dull dumb dump dune dunk duo duplicate durable during dusk dust dusty duty dwarf dwell dying dynamic
each eager ear early earn earnest earth ease easily east eastern easy eat echo economy edge edit edition editor educate education effect effective effectively effort egg eight eighteen eighth eighty either elaborate elbow elder elect electric electrical electricity electronic element elephant elevate eleven else elsewhere email embark embarrass embed embrace emerge emergency emotion emotional emotionally emphasis emphasize employ employee employer empty enable enclose encounter encourage end endless endorse endure enemy energy enforce engage engine engineer enhance enjoy enormous enough enrich enroll ensure enter enterprise entertain enthusiasm entire entirely entitle entrance entry envelope environment envy epic episode equal equally equation equip equipment era erase erect error escape especially essay essential essentially establish estate estimate eternal ethic ethnic evaluate even evening event eventually ever every everybody everyday everyone everything everywhere evidence evident evil evoke evolve exact exactly exam examine example exceed excellent except exception excess exchange excite excited excitement exciting exclude excuse execute exercise exhaust exhibit exist existence exit expand expect expectation expense expensive experience experiment expert explain explanation explode explore explosion export expose express expression extend extension extent external extra extract extraordinary extreme extremely eye eyebrow eyelid eyes
fabric face facilitate facility fact factor factory fade fail failure faint fair fairly faith faithful fake fall false fame familiar family famous fan fancy far fare farewell farm farmer fashion fast fasten fat fatal fate father fault favor favorite fax fear feast feather feature february federal fee feed feedback feel feeling feet fell fellow felt female fence ferry festival fetch fever few fiber fiction field fierce fifteen fifth fifty fight fighter figure file fill film filter final finally finance financial find finding fine finger finish finite fire fireplace firm firmly first fish fist fit five fix flag flame flash flat flavor flaw flee fleet flesh flew flexible flight fling flip float flock flood floor flora flour flow flower flown flu fluent fluid flush flute fly foam focus fog foggy fold folk follow follower following fond food fool foolish foot football forbid force forecast forehead foreign forest forever forget forgive forgot forgotten fork form formal format former formula forth fortunate fortunately fortune forty forward fossil foster fought foul found foundation fountain four fourteen fourth fox fraction fragile frame framework frank frankly fraud free freedom freeze freight french frequent frequently fresh friday fridge friend friendly friendship fright frighten frog from front frost frown froze frozen fruit frustrate fry fuel fulfill full fully fun function fund fundamental funeral funny fur furious furnace furnish furniture further furthermore fuse future
gain galaxy gallery gallon gallop game gang gap garage garbage garden garlic garment gas gasp gate gather gauge gave gay gaze gear gem gender general generally generate generation generous genius genre gentle gently genuine geography germ gesture get ghost giant gift gifted giggle girl girlfriend give given glad glance glare glass gleam glide glimpse glitter global globe gloom gloomy glorious glory gloss glove glow glowing glue go goal goat god goes going gold golden golf gone gonna good goodbye goods goose gorgeous gospel gossip got gotten govern government governor grab grace graceful grade gradual gradually grain gram grand grandfather grandmother grant grape graph grasp grass grateful grave gravel gravity gray graze grease great greater greatest greatly greed greedy green greet grew grief grill grim grin grind grip grit groan grocery groom groove ground group grow grown growth grudge grumble guarantee guard guardian guess guest guide guideline guilt guilty guitar gulf gull gulp gun gut guy gym
habit habitat hail hair half hall hallway halo halt hammer hand handful handle handsome hang happen happily happy harbor hard hardly hardship hardware harm harmful harmony harness harp harsh harvest has hasn't haste hasty hat hatch hate hatred haul haunt have haven't having hawk hay hazard he head headache header headline heal health healthy heap hear heard hearing heart heartbeat heartbreak hearth heat heater heaven heavenly heavy heavily hedge heel height heir held helicopter hell hello helmet help helpful helpless hem hemisphere hen hence her herb herd here hero heroic hers herself hesitate hey hi hidden hide high highlight highly highway hike hill him himself hint hip hire his historian historic historical history hit hitch hive hoarse hobby hockey hold holder hole holiday hollow holly holy home homeless honest honestly honey honor hood hoof hook hoop hop hope hopeful hopefully hopeless horizon horizontal horn horrible horror horse hose hospital host hostile hot hotel hour house household hover how however howl hub hug huge huh hull hum human humble humor hundred hung hunger hungry hunt hunter hurl hurricane hurry hurt husband hush hut hybrid
i i'd i'll i'm i've ice icicle icon idea ideal identical identify identity idle idol if ignore ill illegal illness illustrate image imagine imitate immediate immediately immense immune impact impair impatient implement imply import importance important impose impossible impress impression impressive improve improvement impulse in inch incident include income increase indeed index indicate individual indoor induce industrial industry infant infect infection infer infinite influence inform information ingredient inhabit initial initially initiate inject injure injury ink inland inn inner innocent input inquire insect insert inside insight insist inspect inspire install instance instant instead instinct instruct instruction instrument instrumental insult insure intact integrate integrity intellect intellectual intend intense intensity intent intention interact interest interesting interfere interior internal interpret interrupt interval intervene intimate into introduce introduction intrude invade invent invention invest investigate invisible invite involve inward iron irony irrelevant island isolate issue it item its itself
jacket jade jagged jail jam january jar jaw jazz jealous jealousy jeans jeep jelly jerk jersey jest jet jewel job jog join joint joke jolly jolt journal journey joy joyful judge judgment juice juicy july jump junction june jungle junior junk jury just justice justify jut
keen keep keeper kept kernel kettle key keyboard kick kid kidnap kidney kill killer kilogram kilometer kind kindly kindness king kingdom kiss kit kitchen kite kitten knee kneel knew knife knight knit knob knock knot know knowledge known
label labor laboratory lace lack ladder ladle lady lag laid lake lamb lame lamp land landing landlord landmark landscape lane language lantern lap laptop large largely laser last late lately later latest latter laugh laughter launch laundry lava law lawn lawsuit lawyer lay layer lazy lead leader leaf leaflet league leak lean leap learn learned learning least leather leave leaves lecture led edge ledge left leg legacy legal legend legislation legitimate leisure lemon lend length lens less lesson let letter level lever liberty library license lick lid lie life lift light lighten lightning like likely likewise limb lime limit limitation limp line linen liner linger link lion lip liquid list listen listener lit literal literally literary literature litter little live lively liver living lizard load loaf loan lobby local locate location lock locker lodge loft lofty log logic logical logo lonely long longer look loop loose loosen lord lose loser loss lost lot loud loudly lounge love lovely lover low lower loyal loyalty luck lucky luggage lullaby lumber lump lunar lunch lung lure lurk lush luxury lyric lyrical lyricist lyrics
machine mad madam made magazine magic magical magnet magnificent maid mail main mainly maintain major majority make maker makeup male mall mama mammal man manage management manager mandate mane mango mania manifest manipulate manner manor mansion manual manually manufacture many map maple marathon marble march margin marine mark marker market marriage married marry marsh marvel mask mass massive master masterpiece match mate material math matter mature maximum may maybe mayor maze me meadow meal mean meaning meaningful means meanwhile measure meat mechanic mechanism medal media medical medicine medium meet meeting melancholy mellow melodic melody melt member membership memory men mend mental mention menu merchant mercy mere merely merge merit merry mesh mess message messy metal metaphor meter method microphone microscope mid middle midnight midst might mighty migrate mild mile military milk mill million mimic mind mine mineral mingle minimal minimum minister minor minority mint minus minute miracle mirror mirth mischief miserable misery miss missile missing mission mist mistake misty mix mixed mixer mixture moan moat mob mobile mock mode model moderate modern modest modify moist moisture mold molecule moment momentum monarch monday money monitor monkey monster month monthly mood moody moon moonlight moral morale more moreover morning mortal mortar mosaic mosque mosquito most mostly motel mother motion motive motor motto mound mount mountain mourn mouse mouth move movement movie much mud muddy muffin mug mule multiple multiply mumble mummy munch municipal murder murmur muscle museum music musical musician must mustard mute mutter mutton mutual my myself mysterious mystery myth
nail naive naked name namely nap napkin narrate narrative narrow nasty nation national native natural naturally nature naughty naval navigate navy near nearby nearly neat neatly necessary necessity neck need needle negative neglect negotiate neighbor neighborhood neither neon nephew nerve nervous nest net network neutral never nevertheless new newly news newspaper next nice nicely nick nickel niece night nightmare nine nineteen ninety ninth nitrogen no noble nobody nod noise noisy nominal nominate none nonsense noodle noon nor normal normally north northern nose not notable note notebook nothing notice notify notion noun novel november now nowhere nuclear nude nudge nuisance null number numerous nurse nursery nut nylon
oak oar oasis oat oath obey object objective obligation observe obsess obtain obvious obviously occasion occasional occasionally occupy occur ocean october odd odds odor of off offend offer office officer official often oh oil okay old olive omen omit on once one onion online only onto open openly opera operate operation operator opinion opponent opportunity oppose opposite option or oral orange orbit orchard order ordinary organ organic organize orient origin original originally ornament orphan other others otherwise ought our ours ourselves out outcome outdoor outer outfit outing outline output outrage outside outstanding oven over overall overcome overflow overhead overlap overlook overnight overseas overtake owe owl own owner ownership oxygen
pace pack package packet pad paddle page paid pain painful paint painter painting pair palace pale palm pan pancake panel panic pant pants paper parade paradise paragraph parallel parcel pardon parent park parking parrot part partial partially participate particle particular particularly partly partner partnership party pass passage passenger passing passion passionate passive past pasta paste pasture pat patch patent path pathetic patience patient patrol patron pattern pause pave paw pay payment peace peaceful peak peanut pear pearl peasant pebble peculiar pedal peek peel peep peer peg pen penalty pencil pendulum penetrate penguin penny people pepper per percent percentage perfect perfectly perform performance perhaps period permanent permit persist person personal personality personally persuade pest pet petal petition petrol phantom phase phenomenon philosophy phone photo photograph phrase physical physically piano pick pickle picnic picture pie piece pier pierce pig pigeon pike pile pill pillar pillow pilot pin pinch pine pink pint pioneer pipe pistol pit pitch pitcher pity pixel pizza place placid plain plan plane planet plank plant plastic plate plateau platform play player playful playground plea plead pleasant please pleased pleasure pledge plenty plot plow pluck plug plum plumber plunge plural plus plush pocket pod poem poet poetic poetry point poison poke polar pole police policy polish polite politely political politics poll pollen pollute pollution polo pond ponder pony pool poor pop popcorn poplar popular population porch pore pork port portable portal portion portrait pose position positive possess possession possibility possible possibly post postage poster pot potato potential potentially pound pour poverty powder power powerful practical practically practice praise prank pray prayer preach precede precious precise precisely predict prefer preference pregnant prejudice preliminary premier premise premium prepare prescribe presence present preserve preside president press pressure pretend pretty prevail prevent previous previously prey price pride priest primarily primary prime primitive prince princess principal principle print printer prior priority prison prisoner private privilege prize pro probable probably problem proceed process proclaim produce producer product production profession professional professor profile profit program progress prohibit project prominent promise promote prompt pronounce proof prop proper properly property proportion propose prospect protect protection protein protest proud proudly prove provide province provision provoke prowl prune pry psalm pub public publication publicity publish pudding puddle puff pull pulp pulse pump pumpkin punch punctual punish pupil puppet purchase pure purely purple purpose purse pursue push put puzzle pyramid
qualify quality quantity quarter queen quench query quest question quick quickly quiet quietly quill quilt quit quite quiz quote
rabbit race racial rack radar radiant radiate radical radio radish radius raft rage raid rail railroad rain rainbow rainy raise rake rally ram ramble ran ranch random randomly range rank ransom rap rapid rapidly rare rarely rash rat rate rather ratio rational rattle raven raw ray razor reach react reaction read reader readily reading ready real realistic reality realize really realm reap rear reason reasonable reasonably rebel rebuild recall receipt receive recent recently recipe recite reckless reckon recognize recommend record recorder recording recover recovery recruit red reduce reduction reed reef reel refer reference refine reflect reflection reform refrain refresh refuge refund refuse regain regard regarding regime region register regret regular regularly regulate rehearsal rehearse reign reinforce reject relate relation relationship relative relatively relax release relevant reliable relief relieve religion religious rely remain remark remarkable remedy remember remind remote remove render renew rent repair repeat repeatedly replace reply report reporter represent representative reproduce republic request require requirement rescue research resemble resent reserve reside resident resign resist resistance resolution resolve resort resource respect respective respectively respond response responsibility responsible rest restaurant restore restrain restrict result resume retail retain retire retreat return reveal revenge revenue reverse review revise revive revolt revolution reward rhythm rhythmic rib ribbon rice rich rid riddle ride rider ridge ridiculous rifle right rightly rigid rim ring rinse riot rip ripe ripple rise risk risky ritual rival river road roar roast rob robber robe robot rock rocket rod rode rogue role roll roman romance romantic roof room root rope rose rot rotate rotten rough roughly round route routine row royal rub rubber rubbish ruby rude rug rugged ruin rule ruler rumble rumor run runner running runway rural rush rust rusty ruthless
sack sacred sad saddle sadly sadness safe safely safety saga sage said sail sailor saint sake salad salary sale salmon salon salt salty salute same sample sand sandal sandwich sane sang sank sap sapphire sarcasm sardine sash sat satellite satin satisfy saturate saturday sauce saucer savage save saving saw say scale scalp scam scan scandal scar scarce scarcely scare scared scarf scarlet scatter scene scenery scent schedule scheme scholar scholarship school science scientific scientist scissors scoop scope score scorn scorpion scout scowl scramble scrap scrape scratch scream screen screw script scroll scrub scrutinize sculpture sea seal seam search season seat second secondary secret secretary section sector secure security see seed seek seem seen seep segment seize seldom select selection self selfish sell seller semester senate senator send senior sense sensible sensitive sentence sentiment separate separately sequence serene series serious seriously sermon serpent servant serve service session set settle settlement seven seventeen seventh seventy several severe severely sew shade shadow shadowy shady shaft shake shaky shall shallow shame shampoo shape share shark sharp sharply shatter shave shawl she shed sheep sheer sheet shelf shell shelter shepherd sheriff shield shift shimmer shin shine shiny ship shirt shiver shock shoe shook shoot shop shore short shortly shorts shot should shouldn't shoulder shout shove shovel show shower shown shred shriek shrill shrimp shrine shrink shroud shrub shrug shrunk shudder shuffle shun shut shutter shuttle shy sibling sick sickness side sidewalk sideways sigh sight sign signal signature significance significant silence silent silently silk silky sill silly silver similar similarly simple simply simulate simultaneous sin since sincere sincerely sing singer single singular sink sip sir siren sister sit site situate situation six sixteen sixth sixty size skate sketch ski skid skill skilled skillful skim skin skip skirt skull sky slab slack slam slander slap slash slate slave sled sleek sleep sleepy sleet sleeve slice slick slid slide slight slightly slim slime slimy sling slip slipper slippery slit slogan slope slot slow slowly slug slum slumber slump slung sly smack small smaller smallest smart smash smear smell smile smirk smoke smoky smooth smoothly smudge snack snag snail snake snap snare snarl snatch sneak sneer sneeze sniff snip snob snoop snore snorkel snout snow snowy snug so soak soap soar sob soccer social society sock socket soda sofa soft softly soften soil solar sold soldier sole solely solemn solid solitary solo solution solve somber some somebody somehow someone something sometime sometimes somewhat somewhere son song songs songwriter soon sooner soothe sophisticated soprano sore sorrow sorry sort soul sound soundtrack soup sour source south southern souvenir sow space spacious spade span spare spark sparkle sparrow sparse spasm speak speaker spear special specialist specialize species specific specifically specify specimen spectacle spectacular speech speed spell spelled spelling spend spent sphere spice spicy spider spike spill spin spinach spinal spindle spine spiral spirit spiritual spit spite splash splendid split spoil spoke spoken sponge sponsor spontaneous spoon sport spot spotlight spouse spout spray spread spring sprinkle sprint sprout spruce spun spur spurn spy squad square squash squat squeak squeal squeeze squid squint squirrel stab stable stack stadium staff stage stagger stain stair staircase stake stale stalk stall stammer stamp stand standard standing standpoint staple star starch stare stark start starlight starve state statement static station statistics statue status stay steady steadily steak steal steam steel steep steer stem step stereo stern stew stick sticky stiff still stillness stimulate sting stink stir stitch stock stocking stomach stone stood stool stoop stop storage store stork storm stormy story stout stove stow straight strain strait strand strange strangely stranger strap straw strawberry stray streak stream street streetlight streetlights strength strengthen stress stretch strict strictly stride strike string strip stripe strive stroke stroll strong strongly struck structure struggle strum strung stubborn stuck student studio study stuff stumble stump stun stung stunk stunt stupid sturdy style stylish subject submit subscribe subsequent substance substantial subtle subtract succeed success successful successfully such suck sudden suddenly suffer suffice sufficient sugar suggest suggestion suicide suit suitable suite sulk sullen sulfur sum summarize summary summer summit summon sun sunday sunflower sunglasses sunlight sunny sunrise sunset sunshine super superb superior supermarket superstition supervise supper supplement supply support suppose supposed supreme sure surely surf surface surge surgeon surgery surname surplus surprise surprised surprising surround survey survive suspect suspend suspicion sustain swallow swamp swan swap swarm sway swear sweat sweater sweep sweet sweetly swell swept swift swiftly swim swimmer swing swipe swirl switch sword swore sworn swung syllable symbol sympathetic sympathy symphony symptom sync syndrome synthesis synthetic syrup system
table tablet tack tackle tact tag tail tailor take taken tale talent talk tall tame tan tangle tank tap tape taper target tariff task taste tasty tattoo taught taunt tavern tax taxi tea teach teacher team tear tease technical technique technology tedious teen teenage teenager teeth telegram telephone telescope television tell temper temperature temple temporary tempt temptation ten tenant tend tendency tender tennis tense tension tent tenth term terminal terminate terrace terrible terribly terrific territory terror test testify testimony text texture than thank thankful thanks thanksgiving that that's the theater theatrical thee theft their theirs them theme themselves then theory therapy there there's thermal these they they'd they'll they're they've thick thicken thief thigh thin thing think thinking third thirst thirsty thirteen thirty this thorn thorough thoroughly those though thought thoughtful thousand thread threat threaten three threshold threw thrift thrill thrive throat throb throne throng through throughout throw thrown thrust thud thug thumb thump thunder thursday thus tick ticket tickle tide tidy tie tiger tight tighten tightly tile till tilt timber time timely timer timid tin tiny tip tiptoe tire tired tissue title to toad toast tobacco today toddler toe together toil toilet token told tolerate toll tomato tomb tomorrow ton tone tongue tonight too took tool tooth top topic torch tore torn tornado torpedo torrent tortoise toss total totally touch tough tour tournament toward towards towel tower town toxic toy trace track tracker tracks tractor trade tradition traditional traffic tragedy tragic trail trailer train trainer trait traitor tram tramp trample trance tranquil transact transfer transform transient transit translate transmit transparent transplant transport trap trash travel traveler tray tread treasure treat treatment treaty tree trek tremble tremendous trench trend trial triangle tribe trick trickle tried trifle trigger trim trinity trio trip triple triumph trivial trod trolley troop trophy tropical trot trouble troubled trough troupe trousers trout truce truck trudge true truly trumpet trunk trust truth try tub tube tuck tuesday tuft tug tulip tumble tummy tuna tune tunnel turban turbine turf turkey turmoil turn turning turnip turtle tusk tutor tuxedo twang tweak tweed tweet twelve twenty twice twig twilight twin twine twinkle twirl twist twitch twitter two type typical typically tyrant
ugly ultimate ultimately umbrella unable unanimous unbearable uncertain uncle uncomfortable uncommon unconscious uncover under undergo underground underline underneath understand understanding undertake undertook underwear undo undoubtedly uneasy unequal unexpected unfair unfortunately unhappy uniform unify union unique unit unite unity universe university unjust unknown unless unlike unlikely unlimited unload unlock unlucky unnecessary unpleasant unroll unsafe unseen unsettled unsure until untrue unusual unveil unwilling unwrap up update upgrade uphold upon upper upright uproar upset upside upstairs upstart upstream uptake uptown upward urban urge urgent us usage use used useful useless user usual usually utensil utility utilize utter utterly
vacant vacation vaccine vacuum vague vain vale valley valuable value valve van vanish vanity vapor variable variation variety various varnish vary vase vast vault veal vector veer vegetable vehicle veil vein velvet vendor veneer vengeance venom vent venture venue verb verbal verdict verge verify versatile verse version versus vertical very vessel vest veteran veto vex via viable vibrant vibrate vibration vice vicious victim victor victory video view viewer vigil vigor vigorous vile village villain vine vinegar vineyard vintage violate violation violence violent violet violin viper viral virgin virtual virtually virtue virus visa visible visibly vision visit visitor visual visually vital vitamin vivid vocal vocalist vocals vocation vogue voice void volatile volcano volley volt volume voluntary volunteer vomit vote voter vouch vow vowel voyage vulgar vulnerable vulture
wade wag wage wager wagon waist wait waiter waitress wake waken walk walker wall wallet wallow walnut wander wane want war ward warden wardrobe ware warehouse warfare warm warmly warmth warn warning warp warrant warrior wary was wash wasn't wasp waste watch water waterfall waterproof wave waver wax way wayside we we'd we'll we're we've weak weaken weakness wealth wealthy weapon wear weary weather weave weaver web wedding wedge wednesday weed week weekend weekly weep weigh weight weird welcome weld welfare well went wept were weren't west western wet whale wharf what whatever what's wheat wheel wheeze when whenever where whereas whereby wherever whether which whichever while whim whimper whimsical whine whip whir whirl whisker whiskey whisper whistle white whoever whole wholesale wholesome whom who's whose why wicked wide widely widen widespread widow width wield wife wig wild wilderness wildlife will willing willow wilt wily win wince winch wind window windy wine wing wink winner winter wipe wire wisdom wise wish wisp wistful wit witch with withdraw wither withhold within without witness witty wizard wobble woe woke wolf woman women won wonder wonderful won't wood wooden wool word work worker world worldly worm worn worry worse worship worst worth worthless worthy would wouldn't wound wove woven wrap wrath wreak wreath wreck wren wrench wrest wrestle wretch wriggle wring wrinkle wrist write writer writing written wrong wrote wrung wry
x-ray xenon xerox yacht yak yam yank yard yarn yawn year yearly yearn yeast yell yellow yelp yes yesterday yet yield yodel yoga yogurt yoke yolk yonder you you'd you'll you're you've young younger youngest your yours yourself yourselves youth youthful zebra zenith zero zest zigzag zinc zip zipper zombie zone zoo zoom
acapella adlib adlibs acoustic afterglow alibi alto ambrosia anthemic arpeggio autotune backbeat ballad bassline barline bars beatmaker beats bitcrusher bluesy bpm breakdown bridge cadence capo chorus chromatic compressor contralto countermelody crescendo croon crossfade cutoff daw decibel detune diminuendo dissonance downbeat downlifter drop drumbeat dubstep duets duet echoey echoes eight-bar eighties emcees eq equalizer fadeout falsetto fader flanger folkish formant freestyling freestyle fret fretboard fuzz glissando groove grooves groovin harmonic harmonies harmony headroom hihat hi-hat hiphop hook hooks hummed humming hymn interlude intro intros keychange kickdrum legato lofi lo-fi loopback lyricism lyricist lyrics mastering measure melodic melodies melody meter metronome microfade midi mixdown mixing modulations modulation mono multitrack muted outro outros overdub overdubs overtone pan panning percussion phaser phrasing pitchy pluck polkas polyrhythm popsong pre-chorus prechorus predelay preset presets producer production progression quartet quantize rap rapping refrain resonance reverb reverbs rhapsody rhyme rhymed rhymes rhyming rhythm rhythmic rhythms riff riffs roadtrip rootnote rootsy sample sampled sampler sampling saxophone scale scatting scrub scrubbing self-produced semitone send sends sequencer session sessions shimmer sidestick sidechain singable singalong singer-songwriter sixteen-bar slowjam slur snare soloing soloists songwriter songwriting sonics soprano soulfulness soundboard soundcheck soundscape stanza stanzas staccato stem stems stereo strummed strumming subbass sub-bass submix sustain syncopated syncopation synth synths tambourine tempo tenors timbre tracklist tracks transient transients transpose treble tremolo triad triads triplet triplets turnaround twelve-bar upbeat uplifter vibrato vinyl vocals vocoder vibe vibes voicings verse verses vsts wav wavetable whole-note widescreen wordplay
`;

  const COMMON_TYPOS = {
    mispelled: "misspelled",
    mispell: "misspell",
    mispeling: "misspelling",
    mispeled: "misspelled",
    mispelt: "misspelled",
    misspel: "misspell",
    teh: "the",
    hte: "the",
    adn: "and",
    nad: "and",
    taht: "that",
    tath: "that",
    waht: "what",
    whta: "what",
    wiht: "with",
    wtih: "with",
    yuo: "you",
    oyu: "you",
    yoou: "you",
    youre: "you're",
    theyre: "they're",
    theres: "there's",
    thats: "that's",
    whats: "what's",
    whos: "who's",
    heres: "here's",
    didnt: "didn't",
    doesnt: "doesn't",
    dont: "don't",
    cant: "can't",
    wont: "won't",
    isnt: "isn't",
    arent: "aren't",
    wasnt: "wasn't",
    werent: "weren't",
    havent: "haven't",
    hasnt: "hasn't",
    hadnt: "hadn't",
    wouldnt: "wouldn't",
    couldnt: "couldn't",
    shouldnt: "shouldn't",
    alot: "a lot",
    recieve: "receive",
    recieved: "received",
    recieving: "receiving",
    beleive: "believe",
    beleived: "believed",
    beleiving: "believing",
    acheive: "achieve",
    acheived: "achieved",
    seperate: "separate",
    seperated: "separated",
    seperately: "separately",
    definately: "definitely",
    definatly: "definitely",
    definitly: "definitely",
    occured: "occurred",
    occuring: "occurring",
    untill: "until",
    tommorow: "tomorrow",
    tomorow: "tomorrow",
    tommorrow: "tomorrow",
    toomorrow: "tomorrow",
    rythm: "rhythm",
    rythym: "rhythm",
    rhythem: "rhythm",
    rithm: "rhythm",
    beautifull: "beautiful",
    beutiful: "beautiful",
    beatiful: "beautiful",
    becuase: "because",
    beacuse: "because",
    becasue: "because",
    wierd: "weird",
    thier: "their",
    freind: "friend",
    freinds: "friends",
    accomodate: "accommodate",
    adress: "address",
    begining: "beginning",
    beggining: "beginning",
    calender: "calendar",
    comming: "coming",
    completly: "completely",
    concious: "conscious",
    curiousity: "curiosity",
    decieve: "deceive",
    desparate: "desperate",
    diffrent: "different",
    diferent: "different",
    disapear: "disappear",
    disapoint: "disappoint",
    embarass: "embarrass",
    enviroment: "environment",
    exagerate: "exaggerate",
    excercise: "exercise",
    existance: "existence",
    experiance: "experience",
    familar: "familiar",
    finaly: "finally",
    foriegn: "foreign",
    forver: "forever",
    forevr: "forever",
    foward: "forward",
    goverment: "government",
    grammer: "grammar",
    guarentee: "guarantee",
    guiter: "guitar",
    giutar: "guitar",
    gutiar: "guitar",
    immediatly: "immediately",
    independant: "independent",
    instramental: "instrumental",
    intresting: "interesting",
    knowlege: "knowledge",
    lightening: "lightning",
    lonley: "lonely",
    lyrcis: "lyrics",
    lyrcs: "lyrics",
    lyircs: "lyrics",
    lyricst: "lyricist",
    melodie: "melody",
    meldy: "melody",
    mistery: "mystery",
    neccessary: "necessary",
    necesary: "necessary",
    occassion: "occasion",
    orignal: "original",
    percieve: "perceive",
    perfomance: "performance",
    persue: "pursue",
    peice: "piece",
    posession: "possession",
    probaly: "probably",
    realy: "really",
    relly: "really",
    recomend: "recommend",
    remeber: "remember",
    rember: "remember",
    rhime: "rhyme",
    ryhme: "rhyme",
    ryme: "rhyme",
    ryming: "rhyming",
    sentance: "sentence",
    shaddow: "shadow",
    silhoutte: "silhouette",
    similer: "similar",
    sincerly: "sincerely",
    songwritter: "songwriter",
    songwritting: "songwriting",
    speach: "speech",
    strenght: "strength",
    succesful: "successful",
    suprise: "surprise",
    syallable: "syllable",
    throug: "through",
    tody: "today",
    togehter: "together",
    tounge: "tongue",
    tonite: "tonight",
    truely: "truly",
    unfortunatly: "unfortunately",
    wether: "whether",
    whitch: "which",
    wisper: "whisper",
    writting: "writing",
    yuor: "your",
    youve: "you've",
    theyve: "they've",
    weve: "we've",
    ive: "I've",
    im: "I'm",
    helo: "hello",
    helllo: "hello",
    wrold: "world",
    wolrd: "world",
    luv: "love",
    lvoe: "love",
    niight: "night",
    nigth: "night",
    drak: "dark",
    lgiht: "light",
    ligth: "light",
    streelights: "streetlights",
    chrous: "chorus",
    vres: "verse",
    brige: "bridge",
    somthing: "something",
    everythin: "everything",
    nothign: "nothing",
    midnigth: "midnight",
    shaddows: "shadows",
    ecoes: "echoes",
    heven: "heaven",
    memmory: "memory",
  };

  const VALID_SET = new Set();
  const WORDS_BY_LEN = new Map();

  function addWord(w) {
    const c = String(w || "").trim().toLowerCase();
    if (!c) return;
    if (!VALID_SET.has(c)) {
      VALID_SET.add(c);
      let arr = WORDS_BY_LEN.get(c.length);
      if (!arr) {
        arr = [];
        WORDS_BY_LEN.set(c.length, arr);
      }
      arr.push(c);
    }
  }

  for (const tok of RAW_EXACT_WORDS.split(/\s+/)) {
    const clean = tok.trim().toLowerCase();
    if (!clean) continue;
    addWord(clean);
    if (/^[a-z]{3,}$/.test(clean)) {
      if (!clean.endsWith("'s")) addWord(`${clean}'s`);
      if (!clean.endsWith("s")) {
        if (/(s|sh|ch|x|z)$/.test(clean)) addWord(`${clean}es`);
        else if (/[^aeiou]y$/.test(clean)) addWord(`${clean.slice(0, -1)}ies`);
        else addWord(`${clean}s`);
      }
      if (clean.endsWith("e") && !clean.endsWith("ee")) {
        addWord(`${clean}d`);
        addWord(`${clean.slice(0, -1)}ing`);
        addWord(`${clean}r`);
      } else if (/[^aeiou]y$/.test(clean)) {
        addWord(`${clean.slice(0, -1)}ied`);
        addWord(`${clean.slice(0, -1)}ier`);
        addWord(`${clean.slice(0, -1)}iest`);
        addWord(`${clean}ing`);
      }
    }
  }
  for (const right of Object.values(COMMON_TYPOS)) {
    for (const part of right.split(/\s+/)) addWord(part);
  }
  [
    "am", "bm", "cm", "dm", "em", "fm", "gm",
    "a#", "c#", "d#", "f#", "g#", "ab", "bb", "db", "eb", "gb",
    "bpm", "hz", "khz", "db", "ms", "eq", "vst", "vst3", "aax", "au", "clap",
    "wav", "mp3", "m4a", "flac", "ogg", "aiff", "aac", "wma", "webm", "ptx", "txt", "md", "lrc", "srt", "rtf", "json", "zip",
    "re", "ve", "ll", "tv", "dj", "mc", "la", "ny", "nyc", "ok", "ooh", "aah", "yeah", "yea", "nah", "uh", "mm", "hmm", "woah", "whoa", "hey", "ayy", "yuh",
  ].forEach(addWord);

  const aiCache = new Map();
  let lastEditUndoAt = 0;

  function isKnownWord(raw) {
    const low = String(raw || "").replace(/’/g, "'").toLowerCase();
    if (VALID_SET.has(low)) return true;
    if (low.endsWith("'s") && VALID_SET.has(low.slice(0, -2))) return true;
    if (low.includes("-")) {
      const parts = low.split("-").filter(Boolean);
      if (parts.length >= 2 && parts.every((p) => VALID_SET.has(p) || /^\d+$/.test(p))) return true;
    }
    return false;
  }

  function shouldSkipToken(word, fullText, start, end) {
    if (!word || word.length <= 1) return true;
    if (/^\d+$/.test(word)) return true;
    if (/\d/.test(word) && /^[a-z0-9#+-]+$/i.test(word)) return true;
    const lineStart = fullText.lastIndexOf("\n", Math.max(0, start - 1)) + 1;
    const lineEndRaw = fullText.indexOf("\n", end);
    const lineEnd = lineEndRaw === -1 ? fullText.length : lineEndRaw;
    const lineText = fullText.slice(lineStart, lineEnd);
    const relStart = start - lineStart;
    const openBr = lineText.lastIndexOf("[", relStart);
    const closeBr = openBr >= 0 ? lineText.indexOf("]", openBr) : -1;
    if (openBr >= 0 && (closeBr === -1 || closeBr >= end - lineStart)) return true;
    const prev = start > 0 ? fullText[start - 1] : "";
    const next = end < fullText.length ? fullText[end] : "";
    if (prev === "." || prev === "/" || prev === "\\" || next === "/" || prev === "@") return true;
    if (/^[A-Z]{2,5}$/.test(word)) return true;
    if (/^(gemini|gpt|qwen|llama|claude|gemma|mistral|deepseek)/i.test(word)) return true;
    return false;
  }

  function damerauLevenshtein(a, b) {
    const m = a.length;
    const n = b.length;
    if (m === 0) return n;
    if (n === 0) return m;
    if (Math.abs(m - n) > 3) return Math.abs(m - n);
    const d = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
    for (let i = 0; i <= m; i++) d[i][0] = i;
    for (let j = 0; j <= n; j++) d[0][j] = j;
    for (let i = 1; i <= m; i++) {
      for (let j = 1; j <= n; j++) {
        const cost = a[i - 1] === b[j - 1] ? 0 : 1;
        let v = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
        if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
          v = Math.min(v, d[i - 2][j - 2] + 1);
        }
        d[i][j] = v;
      }
    }
    return d[m][n];
  }

  function matchCase(orig, target) {
    if (!orig || !target) return target;
    if (orig.length >= 2 && orig === orig.toUpperCase() && /[A-Z]/.test(orig)) return target.toUpperCase();
    if (/^[A-Z]/.test(orig) && target[0] && target[0] === target[0].toLowerCase()) {
      return target[0].toUpperCase() + target.slice(1);
    }
    return target;
  }

  function collapseDoubles(s) {
    return s.replace(/(.)\1+/g, "$1");
  }

  function findFuzzyCandidates(low, contextBefore, contextAfter, limit) {
    const candidates = [];
    const minLen = Math.max(2, low.length - 2);
    const maxLen = Math.min(20, low.length + (low.length <= 5 ? 4 : 3));
    const collapsedQuery = collapseDoubles(low);
    const ctx = `${contextBefore || ""} ${contextAfter || ""}`.toLowerCase();

    for (let len = minLen; len <= maxLen; len++) {
      const bucket = WORDS_BY_LEN.get(len);
      if (!bucket) continue;
      for (let i = 0; i < bucket.length; i++) {
        const w = bucket[i];
        if (w === low) continue;
        if (low.length >= 2 && w.startsWith(low)) {
          candidates.push({ word: w, score: 0.7 + (w.length - low.length) * 0.35 - (ctx.includes(w) ? 0.2 : 0) });
          continue;
        }
        if (Math.abs(w.length - low.length) > 2) continue;
        if (low.length >= 4 && w[0] !== low[0] && w[1] !== low[0] && w[0] !== low[1]) continue;
        const dist = damerauLevenshtein(low, w);
        if (dist <= (low.length >= 6 ? 2 : 1) || collapseDoubles(w) === collapsedQuery) {
          let score = dist * 1.4;
          if (collapseDoubles(w) === collapsedQuery) score -= 0.7;
          if (w[0] === low[0]) score -= 0.25;
          if (w[w.length - 1] === low[low.length - 1]) score -= 0.15;
          if (ctx.includes(w)) score -= 0.2;
          candidates.push({ word: w, score });
        }
      }
    }
    candidates.sort((a, b) => a.score - b.score || a.word.length - b.word.length);
    const out = [];
    const seen = new Set();
    for (const c of candidates) {
      if (!seen.has(c.word)) {
        seen.add(c.word);
        out.push(c.word);
        if (out.length >= limit) break;
      }
    }
    return out;
  }

  function findLocalCorrectionAndSuggestions(rawWord, contextBefore = "", contextAfter = "", limit = 7) {
    const trimmed = String(rawWord || "").trim().replace(/’/g, "'");
    if (!trimmed) return { autoCorrect: null, suggestions: [] };
    const low = trimmed.toLowerCase();
    const typo = COMMON_TYPOS[low];
    if (typo) {
      const cased = matchCase(trimmed, typo);
      const rest = findFuzzyCandidates(low, contextBefore, contextAfter, limit)
        .map((w) => matchCase(trimmed, w))
        .filter((w) => w.toLowerCase() !== cased.toLowerCase());
      return { autoCorrect: cased, suggestions: [cased, ...rest].slice(0, limit) };
    }
    if (isKnownWord(low)) {
      const out = [];
      const seen = new Set([low]);
      const pushV = (w) => {
        const cw = w.toLowerCase();
        if (!seen.has(cw) && VALID_SET.has(cw)) {
          seen.add(cw);
          out.push(matchCase(trimmed, cw));
        }
      };
      ["s", "es", "ed", "ing", "ly", "er", "ful", "less"].forEach((suf) => pushV(low + suf));
      for (let len = low.length + 1; len <= Math.min(18, low.length + 5) && out.length < limit; len++) {
        const b = WORDS_BY_LEN.get(len);
        if (!b) continue;
        for (const w of b) {
          if (w.startsWith(low)) {
            pushV(w);
            if (out.length >= limit) break;
          }
        }
      }
      if (out.length < limit) {
        findFuzzyCandidates(low, contextBefore, contextAfter, limit).forEach(pushV);
      }
      return { autoCorrect: null, suggestions: out.slice(0, limit) };
    }
    const ranked = findFuzzyCandidates(low, contextBefore, contextAfter, limit);
    let autoCorrect = null;
    if (ranked.length > 0 && low.length >= 4) {
      const top = ranked[0];
      const d1 = damerauLevenshtein(low, top);
      const collapsedSame = collapseDoubles(low) === collapseDoubles(top);
      const d2 = ranked[1] ? damerauLevenshtein(low, ranked[1]) : 99;
      if ((d1 === 1 && (d2 > 1 || collapsedSame)) || (collapsedSame && d1 <= 2)) {
        autoCorrect = matchCase(trimmed, top);
      }
    }
    return {
      autoCorrect,
      suggestions: ranked.map((w) => matchCase(trimmed, w)).slice(0, limit),
    };
  }

  const WORD_CHAR_RE = /[A-Za-z0-9'’_-]/;
  const TOKEN_RE = /[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*/g;

  function extractWordAtPosition(text, rawOffset) {
    const s = String(text || "");
    if (!s) return null;
    let pos = Math.max(0, Math.min(s.length, Number.isFinite(rawOffset) ? rawOffset : 0));
    if (pos > 0 && (pos === s.length || !WORD_CHAR_RE.test(s[pos])) && WORD_CHAR_RE.test(s[pos - 1])) {
      pos -= 1;
    }
    if (!WORD_CHAR_RE.test(s[pos] || "")) return null;
    let start = pos;
    while (start > 0 && WORD_CHAR_RE.test(s[start - 1])) start--;
    let end = pos + 1;
    while (end < s.length && WORD_CHAR_RE.test(s[end])) end++;
    while (start < end && (s[start] === "-" || s[start] === "'" || s[start] === "’")) start++;
    while (end > start && (s[end - 1] === "-" || s[end - 1] === "'" || s[end - 1] === "’")) end--;
    if (end <= start) return null;
    return {
      word: s.slice(start, end),
      start,
      end,
      contextBefore: s.slice(Math.max(0, start - 140), start),
      contextAfter: s.slice(end, Math.min(s.length, end + 140)),
    };
  }

  function scanMisspellings(text) {
    const s = String(text || "");
    if (!s.trim()) return [];
    const spans = [];
    TOKEN_RE.lastIndex = 0;
    let m;
    while ((m = TOKEN_RE.exec(s)) !== null) {
      const word = m[0];
      const start = m.index;
      const end = start + word.length;
      if (shouldSkipToken(word, s, start, end)) continue;
      const low = word.replace(/’/g, "'").toLowerCase();
      const cached = aiCache.get(low);
      if (cached) {
        if (cached.isValid) continue;
        if (cached.suggestions && cached.suggestions.length > 0) {
          spans.push({
            word,
            start,
            end,
            suggestions: cached.suggestions.map((w) => matchCase(word, w)),
            autoCorrect: cached.autoCorrect ? matchCase(word, cached.autoCorrect) : null,
          });
          continue;
        }
      }
      if (COMMON_TYPOS[low] || !isKnownWord(low)) {
        const before = s.slice(Math.max(0, start - 80), start);
        const after = s.slice(end, Math.min(s.length, end + 80));
        const local = findLocalCorrectionAndSuggestions(word, before, after, 6);
        spans.push({
          word,
          start,
          end,
          suggestions: local.suggestions,
          autoCorrect: local.autoCorrect,
        });
      }
    }
    return spans;
  }

  function isEligibleTextElement(node) {
    if (!node || !node.tagName) return false;
    const tag = String(node.tagName).toUpperCase();
    if (node.disabled || node.readOnly) return false;
    if (node.dataset && node.dataset.noAutocorrect === "true") return false;
    if (tag === "TEXTAREA") return true;
    if (tag === "INPUT") {
      const tp = String(node.type || "text").toLowerCase();
      return tp === "text" || tp === "search" || tp === "url" || tp === "email" || tp === "";
    }
    return false;
  }

  function setNativeValueAndEmit(el, nextValue, caretStart, caretEnd = caretStart) {
    const tag = String(el.tagName || "").toUpperCase();
    const proto = tag === "TEXTAREA" ? window.HTMLTextAreaElement?.prototype : window.HTMLInputElement?.prototype;
    const desc = proto ? Object.getOwnPropertyDescriptor(proto, "value") : null;
    if (desc && typeof desc.set === "function") {
      desc.set.call(el, nextValue);
    } else {
      el.value = nextValue;
    }
    prevValueMap.set(el, nextValue);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    if (typeof el.focus === "function") el.focus();
    if (typeof el.setSelectionRange === "function" && Number.isFinite(caretStart)) {
      try {
        el.setSelectionRange(caretStart, caretEnd);
      } catch {}
    }
  }

  // Mirror measurement for exact character offset on right-click + exact red wavy underline rects
  const MIRROR_PROPS = [
    "boxSizing", "fontFamily", "fontSize", "fontWeight", "fontStyle", "fontVariant",
    "letterSpacing", "wordSpacing", "textTransform", "textIndent", "lineHeight",
    "paddingTop", "paddingRight", "paddingBottom", "paddingLeft",
    "borderTopWidth", "borderRightWidth", "borderBottomWidth", "borderLeftWidth",
    "textAlign", "tabSize",
  ];
  let mirrorEl = null;
  function ensureMirror() {
    if (mirrorEl) return mirrorEl;
    mirrorEl = document.createElement("div");
    mirrorEl.setAttribute("aria-hidden", "true");
    Object.assign(mirrorEl.style, {
      position: "fixed",
      left: "-99999px",
      top: "-99999px",
      visibility: "hidden",
      pointerEvents: "none",
      overflow: "hidden",
      margin: "0",
      background: "transparent",
      borderStyle: "solid",
      borderColor: "transparent",
    });
    document.body.appendChild(mirrorEl);
    return mirrorEl;
  }

  function syncMirrorBox(el) {
    const cs = window.getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    const mir = ensureMirror();
    MIRROR_PROPS.forEach((p) => {
      mir.style[p] = cs[p];
    });
    const isInput = String(el.tagName).toUpperCase() === "INPUT";
    mir.style.width = `${rect.width}px`;
    mir.style.height = `${rect.height}px`;
    mir.style.whiteSpace = isInput ? "pre" : (cs.whiteSpace || "pre-wrap");
    mir.style.wordBreak = isInput ? "normal" : (cs.wordBreak || "break-word");
    mir.style.overflowWrap = isInput ? "normal" : (cs.overflowWrap || "break-word");
    // Place mirror strictly at the same viewport position so client rects match viewport directly (hidden)
    mir.style.left = `${rect.left}px`;
    mir.style.top = `${rect.top}px`;
    return { mir, rect, cs };
  }

  function resolveCharOffsetAtPoint(el, clientX, clientY) {
    const text = String(el.value || "");
    if (!text) return 0;
    try {
      const { mir } = syncMirrorBox(el);
      mir.textContent = text;
      mir.scrollTop = el.scrollTop || 0;
      mir.scrollLeft = el.scrollLeft || 0;
      const node = mir.firstChild;
      if (node && node.nodeType === 3) {
        if (typeof document.caretRangeFromPoint === "function") {
          // Temporarily unhide visibility? No, caretRangeFromPoint works best when fallback binary search checks rects.
        }
        const range = document.createRange();
        let bestIdx = -1;
        let bestDist = Infinity;
        // Binary search vertical line region first if multiline, then scan near click
        const step = Math.max(1, Math.floor(text.length / 80));
        let loApprox = 0;
        let hiApprox = text.length;
        if (text.length > 160) {
          for (let idx = 0; idx <= text.length; idx += step) {
            const end = Math.min(text.length, idx + 1);
            range.setStart(node, idx);
            range.setEnd(node, end);
            const r = range.getBoundingClientRect();
            if (r && r.height > 0 && clientY >= r.top - 12 && clientY <= r.bottom + 12) {
              loApprox = Math.max(0, idx - step);
              hiApprox = Math.min(text.length, idx + step * 2);
              break;
            }
          }
        }
        for (let i = loApprox; i < hiApprox; i++) {
          range.setStart(node, i);
          range.setEnd(node, i + 1);
          const rects = range.getClientRects();
          for (let j = 0; j < rects.length; j++) {
            const r = rects[j];
            if (r.width === 0 && r.height === 0) continue;
            const dx = clientX < r.left ? r.left - clientX : clientX > r.right ? clientX - r.right : 0;
            const dy = clientY < r.top ? r.top - clientY : clientY > r.bottom ? clientY - r.bottom : 0;
            const dist = dx + dy * 4;
            if (dist < bestDist) {
              bestDist = dist;
              bestIdx = i;
            }
            if (dx === 0 && dy === 0) {
              return i;
            }
          }
        }
        if (bestIdx >= 0 && bestDist < 28) return bestIdx;
      }
    } catch {}
    return Number.isFinite(el.selectionStart) ? el.selectionStart : 0;
  }

  // Red wavy underline overlay layer
  let overlayRoot = null;
  let drawRaf = 0;

  function ensureOverlayRoot() {
    if (overlayRoot && document.body.contains(overlayRoot)) return overlayRoot;
    overlayRoot = document.createElement("div");
    overlayRoot.id = "spellUnderlineLayer";
    overlayRoot.className = "spell-underline-layer";
    overlayRoot.setAttribute("aria-hidden", "true");
    document.body.appendChild(overlayRoot);
    return overlayRoot;
  }

  function scheduleRedraw() {
    if (drawRaf) return;
    drawRaf = window.requestAnimationFrame(() => {
      drawRaf = 0;
      renderAllUnderlines();
    });
  }

  function renderAllUnderlines() {
    const root = ensureOverlayRoot();
    if (!spellEnabled) {
      root.innerHTML = "";
      return;
    }
    const candidates = document.querySelectorAll("textarea, input");
    const frag = document.createDocumentFragment();
    const pendingUnknownWords = new Set();
    let sampleTextForAi = "";

    candidates.forEach((el) => {
      if (!isEligibleTextElement(el)) return;
      if (el.spellcheck !== false) el.spellcheck = false;
      const val = String(el.value || "");
      if (!val.trim()) return;
      const rect = el.getBoundingClientRect();
      if (rect.width < 16 || rect.height < 12) return;
      if (rect.bottom < 0 || rect.top > window.innerHeight || rect.right < 0 || rect.left > window.innerWidth) return;
      const cs = window.getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) === 0) return;

      const spans = scanMisspellings(val);
      if (spans.length === 0) return;

      spans.forEach((sp) => {
        const low = sp.word.replace(/’/g, "'").toLowerCase();
        if (!aiCache.has(low) && !COMMON_TYPOS[low]) {
          pendingUnknownWords.add(sp.word);
        }
      });
      if (!sampleTextForAi) sampleTextForAi = val.slice(0, 1200);

      // Build mirror DOM with highlight spans
      const { mir } = syncMirrorBox(el);
      mir.innerHTML = "";
      let cursor = 0;
      const spanEls = [];
      for (const sp of spans) {
        if (sp.start > cursor) {
          mir.appendChild(document.createTextNode(val.slice(cursor, sp.start)));
        }
        const mark = document.createElement("span");
        mark.textContent = val.slice(sp.start, sp.end);
        mir.appendChild(mark);
        spanEls.push(mark);
        cursor = sp.end;
      }
      if (cursor < val.length) {
        mir.appendChild(document.createTextNode(val.slice(cursor)));
      }
      mir.scrollTop = el.scrollTop || 0;
      mir.scrollLeft = el.scrollLeft || 0;

      const padTop = parseFloat(cs.paddingTop) || 0;
      const padLeft = parseFloat(cs.paddingLeft) || 0;
      const padRight = parseFloat(cs.paddingRight) || 0;
      const padBottom = parseFloat(cs.paddingBottom) || 0;
      const bTop = parseFloat(cs.borderTopWidth) || 0;
      const bLeft = parseFloat(cs.borderLeftWidth) || 0;
      const bRight = parseFloat(cs.borderRightWidth) || 0;
      const bBottom = parseFloat(cs.borderBottomWidth) || 0;

      const clipLeft = rect.left + bLeft + Math.min(padLeft, 4);
      const clipTop = rect.top + bTop;
      const clipWidth = Math.max(0, rect.width - bLeft - bRight - Math.min(padLeft + padRight, 6));
      const clipHeight = Math.max(0, rect.height - bTop - bBottom);
      if (clipWidth <= 4 || clipHeight <= 4) return;

      const clipBox = document.createElement("div");
      clipBox.className = "spell-underline-clipbox";
      Object.assign(clipBox.style, {
        position: "fixed",
        left: `${clipLeft}px`,
        top: `${clipTop}px`,
        width: `${clipWidth}px`,
        height: `${clipHeight}px`,
        overflow: "hidden",
        pointerEvents: "none",
      });

      let markCount = 0;
      for (const mark of spanEls) {
        const rects = mark.getClientRects();
        for (let rIdx = 0; rIdx < rects.length; rIdx++) {
          const r = rects[rIdx];
          if (r.width < 3 || r.height < 4) continue;
          const relTop = r.bottom - clipTop - 2.5;
          const relLeft = r.left - clipLeft;
          if (relTop < -4 || relTop > clipHeight + 4) continue;
          const wave = document.createElement("span");
          wave.className = "spell-wave-mark";
          Object.assign(wave.style, {
            left: `${relLeft}px`,
            top: `${relTop}px`,
            width: `${r.width}px`,
          });
          clipBox.appendChild(wave);
          markCount++;
        }
      }
      if (markCount > 0) {
        frag.appendChild(clipBox);
      }
    });

    root.innerHTML = "";
    root.appendChild(frag);

    if (pendingUnknownWords.size > 0) {
      queueAiBackgroundCheck(Array.from(pendingUnknownWords).slice(0, 14), sampleTextForAi);
    }
  }

  let bgCheckTimer = 0;
  let queuedWords = new Set();
  let queuedText = "";

  function queueAiBackgroundCheck(words, text) {
    words.forEach((w) => queuedWords.add(w));
    if (text) queuedText = text;
    clearTimeout(bgCheckTimer);
    bgCheckTimer = window.setTimeout(async () => {
      const batch = Array.from(queuedWords).slice(0, 16);
      queuedWords.clear();
      if (!batch.length || !spellEnabled) return;
      try {
        const resp = await fetch("/api/spellcheck", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ mode: "check", text: queuedText, wordsToCheck: batch }),
        });
        if (!resp.ok) return;
        const data = await resp.json();
        (data.validWords || []).forEach((w) => {
          aiCache.set(String(w).replace(/’/g, "'").toLowerCase(), { isValid: true });
        });
        (data.misspelled || []).forEach((m) => {
          if (!m || !m.word) return;
          aiCache.set(String(m.word).replace(/’/g, "'").toLowerCase(), {
            isValid: false,
            autoCorrect: m.autoCorrect || null,
            suggestions: Array.isArray(m.suggestions) ? m.suggestions : [],
          });
        });
        scheduleRedraw();
      } catch {}
    }, 380);
  }

  // Real-time Spacebar & punctuation autocorrect
  const prevValueMap = new WeakMap();

  document.addEventListener(
    "focusin",
    (e) => {
      const el = e.target;
      if (!isEligibleTextElement(el)) return;
      el.spellcheck = false;
      prevValueMap.set(el, String(el.value || ""));
      scheduleRedraw();
    },
    true
  );

  document.addEventListener(
    "input",
    (e) => {
      const el = e.target;
      if (!isEligibleTextElement(el)) return;
      if (el.spellcheck !== false) el.spellcheck = false;
      const nextText = String(el.value || "");
      const prevText = prevValueMap.has(el) ? prevValueMap.get(el) : "";
      prevValueMap.set(el, nextText);

      if (spellEnabled && nextText.length > prevText.length && nextText.length - prevText.length <= 2) {
        const caret = Number.isFinite(el.selectionStart) ? el.selectionStart : nextText.length;
        if (caret > 1) {
          const boundary = nextText[caret - 1];
          if (boundary && /^[\s.,!?;:]$/.test(boundary)) {
            const span = extractWordAtPosition(nextText, caret - 2);
            if (span && span.end === caret - 1 && !shouldSkipToken(span.word, nextText, span.start, span.end)) {
              const low = span.word.replace(/’/g, "'").toLowerCase();
              const cached = aiCache.get(low);
              let replacement = null;
              if (!cached?.isValid) {
                if (cached?.autoCorrect && cached.autoCorrect.toLowerCase() !== low) {
                  replacement = matchCase(span.word, cached.autoCorrect);
                } else {
                  const local = findLocalCorrectionAndSuggestions(span.word, span.contextBefore, span.contextAfter, 5);
                  if (local.autoCorrect && local.autoCorrect.toLowerCase() !== low) {
                    replacement = local.autoCorrect;
                  }
                }
              }
              if (replacement && replacement !== span.word) {
                const updated = nextText.slice(0, span.start) + replacement + nextText.slice(span.end);
                const nextCaret = caret + (replacement.length - span.word.length);
                prevValueMap.set(el, updated);
                window.requestAnimationFrame(() => {
                  if (String(el.value || "") !== nextText) return;
                  setNativeValueAndEmit(el, updated, nextCaret, nextCaret);
                  scheduleRedraw();
                });
                return;
              }
            }
          }
        }
      }
      scheduleRedraw();
    },
    true
  );

  // Submenu + Notepad-style Context Menu UI
  let submenuEl = null;
  let globalMenuEl = null;
  let activeMenuTarget = null;
  let activeWordSpan = null;
  let hoverCloseTimer = 0;
  let lastTriggerBtn = null;
  let suggestAbortCtrl = null;

  function ensureMenus() {
    if (!submenuEl) {
      submenuEl = document.createElement("div");
      submenuEl.id = "spellingSubmenu";
      submenuEl.className = "context-menu spell-submenu hidden";
      submenuEl.setAttribute("role", "menu");
      submenuEl.setAttribute("aria-label", "Spelling suggestions");
      submenuEl.addEventListener("mousedown", (e) => e.stopPropagation());
      submenuEl.addEventListener("click", (e) => e.stopPropagation());
      submenuEl.addEventListener("contextmenu", (e) => e.preventDefault());
      submenuEl.addEventListener("mouseenter", () => {
        clearTimeout(hoverCloseTimer);
      });
      submenuEl.addEventListener("mouseleave", () => {
        clearTimeout(hoverCloseTimer);
        hoverCloseTimer = window.setTimeout(() => {
          submenuEl?.classList.add("hidden");
        }, 220);
      });
      document.body.appendChild(submenuEl);
    }

    if (!globalMenuEl) {
      globalMenuEl = document.createElement("div");
      globalMenuEl.id = "globalSpellContextMenu";
      globalMenuEl.className = "context-menu hidden";
      globalMenuEl.setAttribute("role", "menu");
      globalMenuEl.setAttribute("aria-label", "Text editing actions");
      globalMenuEl.innerHTML = `
        <button id="gCtxCut" class="context-item" type="button" role="menuitem">Cut</button>
        <button id="gCtxCopy" class="context-item" type="button" role="menuitem">Copy</button>
        <button id="gCtxPaste" class="context-item" type="button" role="menuitem">Paste</button>
        <button id="gCtxSelectAll" class="context-item" type="button" role="menuitem">Select all</button>
        <div class="context-sep"></div>
        <button id="gCtxSpellingTrigger" class="context-item context-item-has-submenu" type="button" role="menuitem">
          <span>Spelling</span>
          <span class="context-submenu-arrow" aria-hidden="true">&#8250;</span>
        </button>
      `;
      globalMenuEl.addEventListener("mousedown", (e) => e.stopPropagation());
      globalMenuEl.addEventListener("click", (e) => e.stopPropagation());
      globalMenuEl.addEventListener("contextmenu", (e) => e.preventDefault());
      document.body.appendChild(globalMenuEl);

      globalMenuEl.querySelector("#gCtxCut").addEventListener("click", async () => {
        const el = activeMenuTarget?.el;
        const s0 = activeMenuTarget?.selStart ?? 0;
        const s1 = activeMenuTarget?.selEnd ?? 0;
        hideAllMenus();
        if (!el || s1 <= s0) return;
        const txt = String(el.value || "");
        const clip = txt.slice(s0, s1);
        try {
          if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(clip);
        } catch {}
        setNativeValueAndEmit(el, txt.slice(0, s0) + txt.slice(s1), s0, s0);
      });

      globalMenuEl.querySelector("#gCtxCopy").addEventListener("click", async () => {
        const el = activeMenuTarget?.el;
        const s0 = activeMenuTarget?.selStart ?? 0;
        const s1 = activeMenuTarget?.selEnd ?? 0;
        hideAllMenus();
        if (!el || s1 <= s0) return;
        const txt = String(el.value || "");
        try {
          if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(txt.slice(s0, s1));
        } catch {}
        el.focus();
        el.setSelectionRange?.(s0, s1);
      });

      globalMenuEl.querySelector("#gCtxPaste").addEventListener("click", async () => {
        const el = activeMenuTarget?.el;
        const s0 = activeMenuTarget?.selStart ?? 0;
        const s1 = activeMenuTarget?.selEnd ?? 0;
        hideAllMenus();
        if (!el) return;
        let paste = "";
        try {
          if (navigator.clipboard?.readText) paste = await navigator.clipboard.readText();
        } catch {}
        if (!paste) {
          el.focus();
          return;
        }
        const txt = String(el.value || "");
        const caret = s0 + paste.length;
        setNativeValueAndEmit(el, txt.slice(0, s0) + paste + txt.slice(s1), caret, caret);
      });

      globalMenuEl.querySelector("#gCtxSelectAll").addEventListener("click", () => {
        const el = activeMenuTarget?.el;
        hideAllMenus();
        if (!el) return;
        el.focus();
        el.setSelectionRange?.(0, String(el.value || "").length);
      });

      const trig = globalMenuEl.querySelector("#gCtxSpellingTrigger");
      trig.addEventListener("mouseenter", () => {
        clearTimeout(hoverCloseTimer);
        openSpellingSubmenuForTrigger(trig);
      });
      trig.addEventListener("mouseleave", () => {
        clearTimeout(hoverCloseTimer);
        hoverCloseTimer = window.setTimeout(() => {
          submenuEl?.classList.add("hidden");
        }, 220);
      });
      trig.addEventListener("click", (ev) => {
        ev.stopPropagation();
        openSpellingSubmenuForTrigger(trig);
      });
    }

    // Inject "Spelling" row dynamically at bottom of #lyricContextMenu (leaving static HTML untouched!)
    const lyricMenu = document.getElementById("lyricContextMenu");
    if (lyricMenu && !document.getElementById("ctxSpellingTrigger")) {
      const sep = document.createElement("div");
      sep.className = "context-sep spell-injected-sep";
      const trig = document.createElement("button");
      trig.id = "ctxSpellingTrigger";
      trig.className = "context-item context-item-has-submenu";
      trig.type = "button";
      trig.setAttribute("role", "menuitem");
      trig.innerHTML = '<span>Spelling</span><span class="context-submenu-arrow" aria-hidden="true">&#8250;</span>';
      trig.addEventListener("mouseenter", () => {
        clearTimeout(hoverCloseTimer);
        openSpellingSubmenuForTrigger(trig);
      });
      trig.addEventListener("mouseleave", () => {
        clearTimeout(hoverCloseTimer);
        hoverCloseTimer = window.setTimeout(() => {
          submenuEl?.classList.add("hidden");
        }, 220);
      });
      trig.addEventListener("click", (ev) => {
        ev.stopPropagation();
        openSpellingSubmenuForTrigger(trig);
      });
      lyricMenu.appendChild(sep);
      lyricMenu.appendChild(trig);
    }
  }

  function hideAllMenus() {
    globalMenuEl?.classList.add("hidden");
    submenuEl?.classList.add("hidden");
    const lyricMenu = document.getElementById("lyricContextMenu");
    if (lyricMenu) lyricMenu.classList.add("hidden");
    if (suggestAbortCtrl) {
      try {
        suggestAbortCtrl.abort();
      } catch {}
      suggestAbortCtrl = null;
    }
  }

  function renderSubmenuContents(suggestions) {
    ensureMenus();
    if (!submenuEl) return;
    submenuEl.innerHTML = "";
    if (activeWordSpan && suggestions.length > 0) {
      suggestions.forEach((wordOpt, idx) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = idx === 0 ? "context-item spell-suggest-btn spell-suggest-primary" : "context-item spell-suggest-btn";
        btn.setAttribute("role", "menuitem");
        btn.textContent = wordOpt;
        btn.addEventListener("click", () => {
          applySuggestedWord(wordOpt);
        });
        submenuEl.appendChild(btn);
      });
    } else if (activeWordSpan) {
      const emptyBtn = document.createElement("button");
      emptyBtn.type = "button";
      emptyBtn.className = "context-item";
      emptyBtn.disabled = true;
      emptyBtn.textContent = "No spelling suggestions";
      submenuEl.appendChild(emptyBtn);
    } else {
      const noneBtn = document.createElement("button");
      noneBtn.type = "button";
      noneBtn.className = "context-item";
      noneBtn.disabled = true;
      noneBtn.textContent = "Right-click a word for suggestions";
      submenuEl.appendChild(noneBtn);
    }

    const sep = document.createElement("div");
    sep.className = "context-sep";
    submenuEl.appendChild(sep);

    const toggleBtn = document.createElement("button");
    toggleBtn.id = "btnToggleSpellCheckMenu";
    toggleBtn.type = "button";
    toggleBtn.className = "context-item";
    toggleBtn.setAttribute("role", "menuitem");
    toggleBtn.textContent = spellEnabled ? "Turn off spell check" : "Turn on spell check";
    toggleBtn.addEventListener("click", () => {
      setSpellCheckEnabled(!spellEnabled);
      hideAllMenus();
    });
    submenuEl.appendChild(toggleBtn);
  }

  function positionSubmenuNearTrigger(trig) {
    if (!submenuEl || !trig) return;
    const tRect = trig.getBoundingClientRect();
    submenuEl.classList.remove("hidden");
    const sW = submenuEl.offsetWidth || 205;
    const sH = submenuEl.offsetHeight || 180;
    const vw = Number(window.innerWidth) || 1280;
    const vh = Number(window.innerHeight) || 800;
    let left = tRect.right + 4;
    if (left + sW > vw - 8) {
      left = Math.max(8, tRect.left - sW - 4);
    }
    let top = tRect.top - 5;
    if (top + sH > vh - 8) {
      top = Math.max(8, vh - sH - 8);
    }
    submenuEl.style.left = `${left}px`;
    submenuEl.style.top = `${top}px`;
  }

  async function openSpellingSubmenuForTrigger(trig) {
    lastTriggerBtn = trig;
    let initialSugs = [];
    if (activeWordSpan) {
      const low = activeWordSpan.word.replace(/’/g, "'").toLowerCase();
      const cached = aiCache.get(low);
      if (cached?.suggestions?.length) {
        initialSugs = cached.suggestions.map((w) => matchCase(activeWordSpan.word, w));
      } else {
        const local = findLocalCorrectionAndSuggestions(
          activeWordSpan.word,
          activeWordSpan.contextBefore,
          activeWordSpan.contextAfter,
          6
        );
        initialSugs = local.suggestions;
      }
    }
    renderSubmenuContents(initialSugs);
    positionSubmenuNearTrigger(trig);

    if (activeWordSpan && activeMenuTarget?.el) {
      if (suggestAbortCtrl) {
        try {
          suggestAbortCtrl.abort();
        } catch {}
      }
      const ctrl = new AbortController();
      suggestAbortCtrl = ctrl;
      try {
        const resp = await fetch("/api/spellcheck", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: ctrl.signal,
          body: JSON.stringify({
            mode: "suggest",
            text: String(activeMenuTarget.el.value || "").slice(0, 1800),
            cursorWord: activeWordSpan.word,
            contextBefore: activeWordSpan.contextBefore,
            contextAfter: activeWordSpan.contextAfter,
          }),
        });
        if (!resp.ok || ctrl.signal.aborted) return;
        const data = await resp.json();
        const aiList = Array.isArray(data.cursorSuggestions) ? data.cursorSuggestions : [];
        if (aiList.length > 0 && !submenuEl?.classList.contains("hidden")) {
          const merged = [];
          const seen = new Set();
          [...aiList, ...initialSugs].forEach((raw) => {
            const c = matchCase(activeWordSpan.word, String(raw || "").trim());
            if (c && !seen.has(c.toLowerCase()) && c.toLowerCase() !== activeWordSpan.word.toLowerCase()) {
              seen.add(c.toLowerCase());
              merged.push(c);
            }
          });
          if (merged.length > 0) {
            aiCache.set(activeWordSpan.word.replace(/’/g, "'").toLowerCase(), {
              isValid: false,
              autoCorrect: data.cursorAutoCorrect || null,
              suggestions: merged,
            });
            renderSubmenuContents(merged.slice(0, 7));
            positionSubmenuNearTrigger(lastTriggerBtn);
          }
        }
      } catch {}
    }
  }

  function applySuggestedWord(wordOpt) {
    const target = activeMenuTarget;
    const span = activeWordSpan;
    hideAllMenus();
    if (!target?.el || !span) return;
    const el = target.el;
    const txt = String(el.value || "");
    // Re-verify span matches current text slice before replacing
    if (txt.slice(span.start, span.end) !== span.word) return;
    const updated = txt.slice(0, span.start) + wordOpt + txt.slice(span.end);
    const nextCaret = span.start + wordOpt.length;
    setNativeValueAndEmit(el, updated, nextCaret, nextCaret);
    scheduleRedraw();
  }

  function setSpellCheckEnabled(enabled) {
    spellEnabled = Boolean(enabled);
    try {
      window.localStorage?.setItem(STORAGE_KEY, spellEnabled ? "true" : "false");
    } catch {}
    document.querySelectorAll("textarea, input").forEach((el) => {
      if (isEligibleTextElement(el)) el.spellcheck = false;
    });
    scheduleRedraw();
  }

  // Capture contextmenu across the ENTIRE app!
  document.addEventListener(
    "contextmenu",
    (e) => {
      const targetEl = e.target;
      if (!isEligibleTextElement(targetEl)) return;
      ensureMenus();
      submenuEl?.classList.add("hidden");

      const val = String(targetEl.value || "");
      const clickOffset = resolveCharOffsetAtPoint(targetEl, e.clientX, e.clientY);
      const span = extractWordAtPosition(val, clickOffset);
      activeWordSpan = span;

      const s0 = Number.isFinite(targetEl.selectionStart) ? targetEl.selectionStart : clickOffset;
      const s1 = Number.isFinite(targetEl.selectionEnd) ? targetEl.selectionEnd : s0;
      activeMenuTarget = { el: targetEl, selStart: Math.min(s0, s1), selEnd: Math.max(s0, s1) };

      // If this is a Lyrics Sheet textarea, app.js opens #lyricContextMenu (and we keep submenu trigger ready inside it).
      if (targetEl.classList?.contains?.("lyrics-textarea")) {
        globalMenuEl?.classList.add("hidden");
        return;
      }

      // Otherwise show Windows 11 Notepad-style universal context menu for ANY other input/textarea in the app!
      e.preventDefault();
      e.stopPropagation();
      const lyricMenu = document.getElementById("lyricContextMenu");
      if (lyricMenu) lyricMenu.classList.add("hidden");

      const hasSel = activeMenuTarget.selEnd > activeMenuTarget.selStart;
      globalMenuEl.querySelector("#gCtxCut").disabled = !hasSel;
      globalMenuEl.querySelector("#gCtxCopy").disabled = !hasSel;
      globalMenuEl.classList.remove("hidden");

      const menuW = globalMenuEl.offsetWidth || 210;
      const menuH = globalMenuEl.offsetHeight || 195;
      const maxX = Math.max(8, (Number(window.innerWidth) || 1280) - menuW - 8);
      const maxY = Math.max(8, (Number(window.innerHeight) || 800) - menuH - 8);
      globalMenuEl.style.left = `${Math.max(8, Math.min(Number(e.clientX || 0), maxX))}px`;
      globalMenuEl.style.top = `${Math.max(8, Math.min(Number(e.clientY || 0), maxY))}px`;
    },
    true
  );

  // Close menus on outside clicks / escape
  document.addEventListener("click", (e) => {
    const insideGlobal = globalMenuEl && globalMenuEl.contains(e.target);
    const insideSub = submenuEl && submenuEl.contains(e.target);
    const lyricMenu = document.getElementById("lyricContextMenu");
    const insideLyric = lyricMenu && lyricMenu.contains(e.target);
    if (!insideGlobal && !insideSub && !insideLyric) {
      hideAllMenus();
    } else if (!insideSub && e.target?.id !== "ctxSpellingTrigger" && e.target?.id !== "gCtxSpellingTrigger") {
      submenuEl?.classList.add("hidden");
    }
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") hideAllMenus();
  });

  window.addEventListener("resize", scheduleRedraw);
  window.addEventListener("scroll", scheduleRedraw, true);

  // Observe dynamic DOM updates (tabs switching, modals opening, sheets added/restored)
  if (typeof MutationObserver === "function") {
    const obs = new MutationObserver(() => scheduleRedraw());
    const startObs = () => {
      if (document.body) {
        obs.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "style", "value"] });
        ensureMenus();
        scheduleRedraw();
      }
    };
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", startObs);
    } else {
      startObs();
    }
  }

  window.SongwriterSpellcheck = {
    isEnabled: () => spellEnabled,
    setEnabled: setSpellCheckEnabled,
    refresh: scheduleRedraw,
    scanMisspellings,
    findLocalCorrectionAndSuggestions,
    COMMON_TYPOS,
  };
})();
