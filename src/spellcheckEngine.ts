// Real-time AI-assisted spell check, Spacebar autocorrect, and contextual suggestion engine.

export interface SpellSpan {
  word: string;
  start: number;
  end: number;
  suggestions: string[];
  autoCorrect: string | null;
}

export interface AutocorrectResult {
  nextText: string;
  nextCaret: number;
  replacedWord: string;
  replacement: string;
  wordStart: number;
  wordEnd: number;
}

export interface AiSpellCacheEntry {
  isValid?: boolean;
  autoCorrect?: string | null;
  suggestions?: string[];
  updatedAt?: number;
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
qualify quality quantity quarter queen queer quench query quest question quick quickly quiet quietly quill quilt quit quite quiz quote
rabbit race racial rack radar radiant radiate radical radio radish radius raft rage raid rail railroad rain rainbow rainy raise rake rally ram ramble ran ranch random randomly range rank ransom rap rapid rapidly rare rarely rash rat rate rather ratio rational rattle raven raw ray razor reach react reaction read reader readily reading ready real realistic reality realize really realm reap rear reason reasonable reasonably rebel rebuild recall receipt receive recent recently recipe recite reckless reckon recognize recommend record recorder recording recover recovery recruit red reduce reduction reed reef reel refer reference refine reflect reflection reform refrain refresh refuge refund refuse regain regard regarding regime region register regret regular regularly regulate rehearsal rehearse reign reinforce reject relate relation relationship relative relatively relax release relevant reliable relief relieve religion religious rely remain remark remarkable remedy remember remind remote remove render renew rent repair repeat repeatedly replace reply report reporter represent representative reproduce republic request require requirement rescue research resemble resent reserve reside resident resign resist resistance resolution resolve resort resource respect respective respectively respond response responsibility responsible rest restaurant restore restrain restrict result resume retail retain retire retreat return reveal revenge revenue reverse review revise revive revolt revolution reward rhythm rhythmic rib ribbon rice rich rid riddle ride rider ridge ridiculous rifle right rightly rigid rim ring rinse riot rip ripe ripple rise risk risky ritual rival river road roar roast rob robber robe robot rock rocket rod rode rogue role roll roman romance romantic roof room root rope rose rot rotate rotten rough roughly round route routine row royal rub rubber rubbish ruby rude rug rugged ruin rule ruler rumble rumor run runner running runway rural rush rust rusty ruthless
sack sacred sad saddle sadly sadness safe safely safety saga sage said sail sailor saint sake salad salary sale salmon salon salt salty salute same sample sand sandal sandwich sane sang sank sap sapphire sarcasm sardine sash sat satellite satin satisfy saturate saturday sauce saucer savage save saving saw say scale scalp scam scan scandal scar scarce scarcely scare scared scarf scarlet scatter scene scenery scent schedule scheme scholar scholarship school science scientific scientist scissors scoop scope score scorn scorpion scout scowl scramble scrap scrape scratch scream screen screw script scroll scrub scrutinize sculpture sea seal seam search season seat second secondary secret secretary section sector secure security see seed seek seem seen seep segment seize seldom select selection self selfish sell seller semester senate senator send senior sense sensible sensitive sentence sentiment separate separately sequence serene series serious seriously sermon serpent servant serve service session set settle settlement seven seventeen seventh seventy several severe severely sew shade shadow shadowy shady shaft shake shaky shall shallow shame shampoo shape share shark sharp sharply shatter shave shawl she shed sheep sheer sheet shelf shell shelter shepherd sheriff shield shift shimmer shin shine shiny ship shirt shiver shock shoe shook shoot shop shore short shortly shorts shot should shouldn't shoulder shout shove shovel show shower shown shred shriek shrill shrimp shrine shrink shroud shrub shrug shrunk shudder shuffle shun shut shutter shuttle shy sibling sick sickness side sidewalk sideways sigh sight sign signal signature significance significant silence silent silently silk silky sill silly silver similar similarly simple simply simulate simultaneous sin since sincere sincerely sing singer single singular sink sip sir siren sister sit site situate situation six sixteen sixth sixty size skate sketch ski skid skill skilled skillful skim skin skip skirt skull sky slab slack slam slander slap slash slate slave sled sleek sleep sleepy sleet sleeve slice slick slid slide slight slightly slim slime slimy sling slip slipper slippery slit slogan slope slot slow slowly slug slum slumber slump slung sly smack small smaller smallest smart smash smear smell smile smirk smoke smoky smooth smoothly smudge snack snag snail snake snap snare snarl snatch sneak sneer sneeze sniff snip snob snoop snore snorkel snout snow snowy snug so soak soap soar sob soccer social society sock socket soda sofa soft softly soften soil solar sold soldier sole solely solemn solid solitary solo solution solve somber some somebody somehow someone something sometime sometimes somewhat somewhere son song songs songwriter soon sooner soothe sophisticated soprano sore sorrow sorry sort soul sound soundtrack soup sour source south southern souvenir sow space spacious spade span spare spark sparkle sparrow sparse spasm speak speaker spear special specialist specialize species specific specifically specify specimen spectacle spectacular speech speed spell spelled spelling spend spent sphere spice spicy spider spike spill spin spinach spinal spindle spine spiral spirit spiritual spit spite splash splendid split spoil spoke spoken sponge sponsor spontaneous spoon sport spot spotlight spouse spout spray spread spring sprinkle sprint sprout spruce spun spur spurn spy squad square squash squat squeak squeal squeeze squid squint squirrel stab stable stack stadium staff stage stagger stain stair staircase stake stale stalk stall stammer stamp stand standard standing standpoint staple star starch stare stark start starlight starve state statement static station statistics statue status stay steady steadily steak steal steam steel steep steer stem step stereo stern stew stick sticky stiff still stillness stimulate sting stink stir stitch stock stocking stomach stone stood stool stoop stop storage store stork storm stormy story stout stove stow straight strain strait strand strange strangely stranger strap straw strawberry stray streak stream street streetlight streetlights strength strengthen stress stretch strict strictly stride strike string strip stripe strive stroke stroll strong strongly struck structure struggle strum strung stubborn stuck student studio study stuff stumble stump stun stung stunk stunt stupid sturdy style stylish subject submit subscribe subsequent substance substantial subtle subtract succeed success successful successfully such suck sudden suddenly suffer suffice sufficient sugar suggest suggestion suicide suit suitable suite sulk sullen sulfur sum summarize summary summer summit summon sun sunday sunflower sunglasses sunlight sunny sunrise sunset sunshine super superb superior supermarket superstition supervise supper supplement supply support suppose supposed supreme sure surely surf surface surge surgeon surgery surname surplus surprise surprised surprising surround survey survive suspect suspend suspicion sustain swallow swamp swan swap swarm sway swear sweat sweater sweep sweet sweetly swell swept swift swiftly swim swimmer swing swipe swirl switch sword swore sworn swung syllable symbol sympathetic sympathy symphony symptom sync syndrome synthesis synthetic syrup system
table tablet tack tackle tact tag tail tailor take taken tale talent talk tall tame tan tangle tank tap tape taper target tariff task taste tasty tattoo taught taunt tavern tax taxi tea teach teacher team tear tease technical technique technology tedious teen teenage teenager teeth telegram telephone telescope television tell temper temperature temple temporary tempt temptation ten tenant tend tendency tender tennis tense tension tent tenth term terminal terminate terrace terrible terribly terrific territory terror test testify testimony text texture than thank thankful thanks thanksgiving that that's the theater theatrical thee theft their theirs them theme themselves then theory therapy there there's thermal these they they'd they'll they're they've thick thicken thief thigh thin thing think thinking third thirst thirsty thirteen thirty this thorn thorough thoroughly those though thought thoughtful thousand thread threat threaten three threshold threw thrift thrill thrive throat throb throne throng through throughout throw thrown thrust thud thug thumb thump thunder thursday thus tick ticket tickle tide tidy tie tiger tight tighten tightly tile till tilt timber time timely timer timid tin tiny tip tiptoe tire tired tissue title to toad toast tobacco today toddler toe together toil toilet token told tolerate toll tomato tomb tomorrow ton tone tongue tonight too took tool tooth top topic torch tore torn tornado torpedo torrent tortoise toss total totally touch tough tour tournament toward towards towel tower town toxic toy trace track tracker tracks tractor trade tradition traditional traffic tragedy tragic trail trailer train trainer trait traitor tram tramp trample trance tranquil transact transfer transform transient transit translate transmit transparent transplant transport trap trash travel traveler tray tread treasure treat treatment treaty tree trek tremble tremendous trench trend trial triangle tribe trick trickle tried trifle trigger trim trinity trio trip triple triumph trivial trod trolley troop trophy tropical trot trouble troubled trough troupe trousers trout truce truck trudge true truly trumpet trunk trust truth try tub tube tuck tuesday tuft tug tulip tumble tummy tuna tune tunnel turban turbine turf turkey turmoil turn turning turnip turtle tusk tutor tuxedo twang tweak tweed tweet twelve twenty twice twig twilight twin twine twinkle twirl twist twitch twitter two type typical typically tyrant
ugly ultimate ultimately umbrella unable unanimous unbearable uncertain uncle uncomfortable uncommon unconscious uncover under undergo underground underline underneath understand understanding undertake undertook underwear undo undoubtedly uneasy unequal unexpected unfair unfortunately unhappy uniform unify union unique unit unite unity universe university unjust unknown unless unlike unlikely unlimited unload unlock unlucky unnecessary unpleasant unroll unsafe unseen unsettled unsure until untrue unusual unveil unwilling unwrap up update upgrade uphold upon upper upright uproar upset upside upstairs upstart upstream uptake uptown upward urban urge urgent us usage use used useful useless user usual usually utensil utility utilize utter utterly
vacant vacation vaccine vacuum vague vain vale valley valuable value valve van vanish vanity vapor variable variation variety various varnish vary vase vast vault veal vector veer vegetable vehicle veil vein velvet vendor veneer vengeance venom vent venture venue verb verbal verdict verge verify versatile verse version versus vertical very vessel vest veteran veto vex via viable vibrant vibrate vibration vice vicious victim victor victory video view viewer vigil vigor vigorous vile village villain vine vinegar vineyard vintage violate violation violence violent violet violin viper viral virgin virtual virtually virtue virus visa visible visibly vision visit visitor visual visually vital vitamin vivid vocal vocalist vocals vocation vogue voice void volatile volcano volley volt volume voluntary volunteer vomit vote voter vouch vow vowel voyage vulgar vulnerable vulture
wade wag wage wager wagon waist wait waiter waitress wake waken walk walker wall wallet wallow walnut wander wane want war ward warden wardrobe ware warehouse warfare warm warmly warmth warn warning warp warrant warrior wary was wash wasn't wasp waste watch water waterfall waterproof wave waver wax way wayside we we'd we'll we're we've weak weaken weakness wealth wealthy weapon wear weary weather weave weaver web wedding wedge wednesday weed week weekend weekly weep weigh weight weird welcome weld welfare well went wept were weren't west western wet whale wharf what whatever what's wheat wheel wheeze when whenever where whereas whereby wherever whether which whichever while whim whimper whimsical whine whip whir whirl whisker whiskey whisper whistle white whoever whole wholesale wholesome whom who's whose why wicked wide widely widen widespread widow width wield wife wig wild wilderness wildlife will willing willow wilt wily win wince winch wind window windy wine wing wink winner winter wipe wire wisdom wise wish wisp wistful wit witch with withdraw wither withhold within without witness witty wizard wobble woe woke wolf woman women won wonder wonderful won't wood wooden wool word work worker world worldly worm worn worry worse worship worst worth worthless worthy would wouldn't wound wove woven wrap wrath wreak wreath wreck wren wrench wrest wrestle wretch wriggle wring wrinkle wrist write writer writing written wrong wrote wrung wry
x-ray xenon xerox yacht yak yam yank yard yarn yawn year yearly yearn yeast yell yellow yelp yes yesterday yet yield yodel yoga yogurt yoke yolk yonder you you'd you'll you're you've young younger youngest your yours yourself yourselves youth youthful zebra zenith zero zest zigzag zinc zip zipper zombie zone zoo zoom
`;

const EXTRA_SONGWRITING_WORDS = `
acapella adlib adlibs acoustic afterglow alibi alto ambrosia anthemic arpeggio autotune backbeat ballad bassline barline bars beatmaker beats bitcrusher bluesy bpm breakdown bridge cadence capo chorus chromatic cma compressor contralto countermelody crescendo croon crossfade cutoff chorus cymatics daw decibel detune diminuendo dissonance downbeat downlifter drop drumbeat dubstep duets duet echoey echos echoes eight-bar eighties emcees chorus eq equalizer fadeout falsetto fader feedback flanger folkish formant freestyling freestyle fret fretboard fuzz glissando groove grooves groovin harmonic harmonies harmony headroom hihat hi-hat hiphop hook hooks hummed humming hymn interlude intro intros keychange kickdrum legato lofi lo-fi loopback lyricism lyricist lyrics major mastering measure melodic melodies melody meter metronome microfade midi mixdown mixing modulations modulation mono multitrack muted outro outros overdub overdubs overtone pan panning percussion phaser phrasing pitchy pluck polkas polyrhythm popsong pre-chorus prechorus predelay preset presets producer production progression punch-in quartet quantize rap rapping refrain resonance reverb reverbs rhapsody rhyme rhymed rhymes rhyming rhythm rhythmic rhythms riff riffs roadtrip rootnote rootsy sample sampled sampler sampling saxophone scale scatting scrub scrubbing self-produced semitone send sends sequencer session sessions shimmer sidestick sidechain singable singalong singer-songwriter sixteen-bar slowjam slur snare soloing soloists songwriter songwriting sonics soprano soulfulness soundboard soundcheck soundscape stanza stanzas staccato stem stems stereo strummed strumming subbass sub-bass submix sustain syncopated syncopation synth synths tambourine tempo tenors timbre tracklist tracks transient transients transpose treble tremolo triad triads triplet triplets turnaround twelve-bar upbeat uplifter vibrato vinyl vocals vocoder vibe vibes voicings verse verses vsts wav wavetable whole-note widescreen wordplay
`;

// Curated unambiguous typo -> exact intended spelling map (matched case-insensitively)
export const COMMON_TYPOS: Record<string, string> = {
  mispelled: 'misspelled',
  mispell: 'misspell',
  mispeling: 'misspelling',
  mispeled: 'misspelled',
  teh: 'the',
  hte: 'the',
  adn: 'and',
  nad: 'and',
  taht: 'that',
  tath: 'that',
  waht: 'what',
  whta: 'what',
  wiht: 'with',
  wtih: 'with',
  yuo: 'you',
  oyu: 'you',
  yoou: 'you',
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
  alot: 'a lot',
  recieve: 'receive',
  recieved: 'received',
  recieving: 'receiving',
  beleive: 'believe',
  beleived: 'believed',
  beleiving: 'believing',
  acheive: 'achieve',
  acheived: 'achieved',
  seperate: 'separate',
  seperated: 'separated',
  seperately: 'separately',
  definately: 'definitely',
  definatly: 'definitely',
  definitly: 'definitely',
  occured: 'occurred',
  occuring: 'occurring',
  untill: 'until',
  tommorow: 'tomorrow',
  tomorow: 'tomorrow',
  tommorrow: 'tomorrow',
  toomorrow: 'tomorrow',
  rythm: 'rhythm',
  rythym: 'rhythm',
  rhythem: 'rhythm',
  rithm: 'rhythm',
  beautifull: 'beautiful',
  beutiful: 'beautiful',
  beatiful: 'beautiful',
  becuase: 'because',
  beacuse: 'because',
  becasue: 'because',
  bcz: 'because',
  wierd: 'weird',
  thier: 'their',
  freind: 'friend',
  freinds: 'friends',
  accomodate: 'accommodate',
  acommodate: 'accommodate',
  adress: 'address',
  addres: 'address',
  begining: 'beginning',
  beggining: 'beginning',
  calender: 'calendar',
  cemetary: 'cemetery',
  collegue: 'colleague',
  comming: 'coming',
  commitee: 'committee',
  completly: 'completely',
  concious: 'conscious',
  curiousity: 'curiosity',
  decieve: 'deceive',
  desparate: 'desperate',
  develope: 'develop',
  diffrent: 'different',
  diferent: 'different',
  dilema: 'dilemma',
  disapear: 'disappear',
  disapoint: 'disappoint',
  embarass: 'embarrass',
  enviroment: 'environment',
  exagerate: 'exaggerate',
  excercise: 'exercise',
  existance: 'existence',
  experiance: 'experience',
  familar: 'familiar',
  finaly: 'finally',
  foriegn: 'foreign',
  forver: 'forever',
  forevr: 'forever',
  foward: 'forward',
  goverment: 'government',
  grammer: 'grammar',
  gratefull: 'grateful',
  guarentee: 'guarantee',
  guiter: 'guitar',
  giutar: 'guitar',
  gutiar: 'guitar',
  happilyy: 'happily',
  harrass: 'harass',
  hearbeat: 'heartbeat',
  heartbrek: 'heartbreak',
  hight: 'height',
  humourous: 'humorous',
  immediatly: 'immediately',
  imediately: 'immediately',
  independant: 'independent',
  instramental: 'instrumental',
  instrumentl: 'instrumental',
  instumental: 'instrumental',
  intresting: 'interesting',
  knowlege: 'knowledge',
  liason: 'liaison',
  lightening: 'lightning',
  lonley: 'lonely',
  lyrcis: 'lyrics',
  lyrcs: 'lyrics',
  lyircs: 'lyrics',
  lyrclist: 'lyricist',
  lyricst: 'lyricist',
  maintainance: 'maintenance',
  medleyy: 'medley',
  melodie: 'melody',
  meldy: 'melody',
  millenium: 'millennium',
  miniscule: 'minuscule',
  mischeif: 'mischief',
  mispelt: 'misspelled',
  misspel: 'misspell',
  mistery: 'mystery',
  mysterous: 'mysterious',
  neccessary: 'necessary',
  necesary: 'necessary',
  neice: 'niece',
  noice: 'noise',
  noticable: 'noticeable',
  occassion: 'occasion',
  occurence: 'occurrence',
  ommision: 'omission',
  oppertunity: 'opportunity',
  orignal: 'original',
  parrallel: 'parallel',
  pasttime: 'pastime',
  peculier: 'peculiar',
  percieve: 'perceive',
  perfomance: 'performance',
  permanant: 'permanent',
  persue: 'pursue',
  peice: 'piece',
  plagiarise: 'plagiarize',
  posession: 'possession',
  potental: 'potential',
  prefered: 'preferred',
  privelege: 'privilege',
  probaly: 'probably',
  proccess: 'process',
  promiss: 'promise',
  pronounciation: 'pronunciation',
  publically: 'publicly',
  quiest: 'quiet',
  realy: 'really',
  relly: 'really',
  recommand: 'recommend',
  recomend: 'recommend',
  refered: 'referred',
  religous: 'religious',
  remmember: 'remember',
  remeber: 'remember',
  rember: 'remember',
  reminice: 'reminisce',
  resistence: 'resistance',
  responce: 'response',
  responsiblity: 'responsibility',
  rhime: 'rhyme',
  rhymee: 'rhyme',
  ryhme: 'rhyme',
  ryme: 'rhyme',
  ryming: 'rhyming',
  rhymin: 'rhyming',
  sacrilegious: 'sacrilegious',
  schdule: 'schedule',
  shedule: 'schedule',
  sentance: 'sentence',
  shaddow: 'shadow',
  shiningg: 'shining',
  silhoutte: 'silhouette',
  silouette: 'silhouette',
  similer: 'similar',
  sincerly: 'sincerely',
  songwritter: 'songwriter',
  songwritting: 'songwriting',
  speach: 'speech',
  strenght: 'strength',
  studing: 'studying',
  succede: 'succeed',
  succesful: 'successful',
  suprise: 'surprise',
  surprize: 'surprise',
  syallable: 'syllable',
  sylable: 'syllable',
  tempature: 'temperature',
  tendancy: 'tendency',
  therefor: 'therefore',
  treshold: 'threshold',
  throug: 'through',
  thrugh: 'through',
  tody: 'today',
  togehter: 'together',
  toggther: 'together',
  tounge: 'tongue',
  tonite: 'tonight',
  tonigh: 'tonight',
  truely: 'truly',
  unfortunatly: 'unfortunately',
  unnecesary: 'unnecessary',
  vaccum: 'vacuum',
  vegtable: 'vegetable',
  vehical: 'vehicle',
  vibrateing: 'vibrating',
  viciouss: 'vicious',
  wether: 'whether',
  whereever: 'wherever',
  whitch: 'which',
  wisper: 'whisper',
  whispr: 'whisper',
  writting: 'writing',
  writeing: 'writing',
  yuor: 'your',
  youve: "you've",
  theyve: "they've",
  weve: "we've",
  ive: "I've",
  im: "I'm",
  helo: 'hello',
  helllo: 'hello',
  wrold: 'world',
  wolrd: 'world',
  wordl: 'world',
  luv: 'love',
  lov: 'love',
  lvoe: 'love',
  niight: 'night',
  nigth: 'night',
  nighht: 'night',
  drak: 'dark',
  lgiht: 'light',
  ligth: 'light',
  lihgts: 'lights',
  ligths: 'lights',
  streelights: 'streetlights',
  streetlighs: 'streetlights',
  streeet: 'street',
  chrous: 'chorus',
  chrorus: 'chorus',
  vres: 'verse',
  vrse: 'verse',
  brige: 'bridge',
  bridg: 'bridge',
  hok: 'hook',
  outo: 'outro',
  intr: 'intro',
  somthing: 'something',
  somethign: 'something',
  everythin: 'everything',
  everythign: 'everything',
  nothign: 'nothing',
  someoen: 'someone',
  everynoe: 'everyone',
  alwys: 'always',
  alwayss: 'always',
  nevr: 'never',
  midnigth: 'midnight',
  midnght: 'midnight',
  mornign: 'morning',
  mornin: 'morning',
  shaddows: 'shadows',
  ecoes: 'echoes',
  echoess: 'echoes',
  whispper: 'whisper',
  breeeze: 'breeze',
  breeth: 'breathe',
  brethe: 'breathe',
  thundr: 'thunder',
  thuner: 'thunder',
  silnce: 'silence',
  silenec: 'silence',
  promse: 'promise',
  heven: 'heaven',
  heavn: 'heaven',
  angl: 'angel',
  angell: 'angel',
  memmory: 'memory',
  memry: 'memory',
  memorries: 'memories',
  strangr: 'stranger',
  forgivee: 'forgive',
  forgt: 'forgot',
  fadedd: 'faded',
  brokenn: 'broken',
  drivng: 'driving',
  runnng: 'running',
  fallng: 'falling',
  flyng: 'flying',
  cryng: 'crying',
  waitng: 'waiting',
  walkng: 'walking',
  talkng: 'talking',
  thinkng: 'thinking',
  feelin: 'feeling',
  feelng: 'feeling',
  dreamng: 'dreaming',
  singng: 'singing',
  playng: 'playing',
  stayng: 'staying',
};

const VALID_WORD_SET: Set<string> = new Set();
const VALID_WORDS_BY_LENGTH: Map<number, string[]> = new Map();

function addWord(w: string) {
  const clean = w.trim().toLowerCase();
  if (!clean) return;
  if (!VALID_WORD_SET.has(clean)) {
    VALID_WORD_SET.add(clean);
    const bucket = VALID_WORDS_BY_LENGTH.get(clean.length) || [];
    bucket.push(clean);
    VALID_WORDS_BY_LENGTH.set(clean.length, bucket);
  }
}

export const CUSTOM_DICTIONARY_STORAGE_KEY = 'ai_songwriter_custom_dictionary_v1';
const CUSTOM_DICTIONARY_SET = new Set<string>();

export function normalizeDictionaryKey(rawWord: string): string {
  return String(rawWord || '').trim().replace(/’/g, "'").toLowerCase();
}

export function loadCustomDictionaryFromStorage(): string[] {
  CUSTOM_DICTIONARY_SET.clear();
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const raw = window.localStorage.getItem(CUSTOM_DICTIONARY_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          for (const item of parsed) {
            const low = normalizeDictionaryKey(String(item || ''));
            if (!low) continue;
            CUSTOM_DICTIONARY_SET.add(low);
            addWord(low);
          }
        }
      }
    }
  } catch {}
  return Array.from(CUSTOM_DICTIONARY_SET);
}

export function initLexicon() {
  const tokens = `${RAW_EXACT_WORDS} ${EXTRA_SONGWRITING_WORDS}`.split(/\s+/);
  for (const tok of tokens) {
    const clean = tok.trim().toLowerCase();
    if (!clean) continue;
    addWord(clean);
    // Add safe possessive and basic regular suffixes for alphabetical root words >= 3 chars
    if (/^[a-z]{3,}$/.test(clean)) {
      if (!clean.endsWith("'s")) addWord(`${clean}'s`);
      if (!clean.endsWith('s')) {
        if (/(s|sh|ch|x|z)$/.test(clean)) addWord(`${clean}es`);
        else if (/[^aeiou]y$/.test(clean)) addWord(`${clean.slice(0, -1)}ies`);
        else addWord(`${clean}s`);
      }
      if (clean.endsWith('e') && !clean.endsWith('ee')) {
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
  // Musical & technical shorthands
  const shorthands = [
    'am', 'bm', 'cm', 'dm', 'em', 'fm', 'gm',
    'a#', 'c#', 'd#', 'f#', 'g#', 'ab', 'bb', 'db', 'eb', 'gb',
    'a#m', 'c#m', 'd#m', 'f#m', 'g#m', 'abm', 'bbm', 'ebm',
    'bpm', 'hz', 'khz', 'db', 'ms', 'eq', 'vst', 'vst3', 'aax', 'au', 'clap',
    'wav', 'mp3', 'm4a', 'flac', 'ogg', 'aiff', 'aac', 'wma', 'webm', 'ptx', 'txt', 'md', 'lrc', 'srt', 'rtf', 'json', 'zip',
    're', 've', 'll', 'tv', 'dj', 'mc', 'la', 'ny', 'nyc', 'ok', 'ooh', 'aah', 'yeah', 'yea', 'nah', 'uh', 'mm', 'hmm', 'woah', 'whoa', 'hey', 'ayy', 'yuh',
  ];
  for (const s of shorthands) addWord(s);
  loadCustomDictionaryFromStorage();
}

initLexicon();

export function getCustomDictionaryWords(): string[] {
  return Array.from(CUSTOM_DICTIONARY_SET);
}

export function isWordInCustomDictionary(rawWord: string): boolean {
  const low = normalizeDictionaryKey(rawWord);
  if (!low) return false;
  if (CUSTOM_DICTIONARY_SET.has(low)) return true;
  if (low.endsWith("'s")) {
    const stem = low.slice(0, -2);
    if (CUSTOM_DICTIONARY_SET.has(stem)) return true;
  }
  return false;
}

export function addWordToCustomDictionary(rawWord: string): string[] {
  const low = normalizeDictionaryKey(rawWord);
  if (!low) return getCustomDictionaryWords();
  CUSTOM_DICTIONARY_SET.add(low);
  addWord(low);
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(
        CUSTOM_DICTIONARY_STORAGE_KEY,
        JSON.stringify(Array.from(CUSTOM_DICTIONARY_SET).sort())
      );
    }
  } catch {}
  return getCustomDictionaryWords();
}

export function isKnownDictionaryWord(rawWord: string): boolean {
  const lower = normalizeDictionaryKey(rawWord);
  if (CUSTOM_DICTIONARY_SET.has(lower) || VALID_WORD_SET.has(lower)) return true;
  if (lower.endsWith("'s")) {
    const stem = lower.slice(0, -2);
    if (CUSTOM_DICTIONARY_SET.has(stem) || VALID_WORD_SET.has(stem)) return true;
  }
  if (lower.includes('-')) {
    const parts = lower.split('-').filter(Boolean);
    if (
      parts.length >= 2 &&
      parts.every((p) => CUSTOM_DICTIONARY_SET.has(p) || VALID_WORD_SET.has(p) || /^\d+$/.test(p))
    ) {
      return true;
    }
  }
  return false;
}

export function shouldSkipSpellToken(word: string, fullText: string, start: number, end: number): boolean {
  if (!word || word.length <= 1) return true;
  if (/^\d+$/.test(word)) return true;
  if (/\d/.test(word) && /^[a-z0-9#+-]+$/i.test(word)) return true;
  // Skip bracketed section tags like [Verse 1], [Pre-Chorus], [Bridge], [Hook], [Outro]
  const lineStart = fullText.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
  const lineEndRaw = fullText.indexOf('\n', end);
  const lineEnd = lineEndRaw === -1 ? fullText.length : lineEndRaw;
  const lineText = fullText.slice(lineStart, lineEnd);
  const relStart = start - lineStart;
  const openBracket = lineText.lastIndexOf('[', relStart);
  const closeBracket = openBracket >= 0 ? lineText.indexOf(']', openBracket) : -1;
  if (openBracket >= 0 && (closeBracket === -1 || closeBracket >= end - lineStart)) {
    return true;
  }
  // Skip URLs or file extensions like .wav / .mp3 / .gguf
  const prevChar = start > 0 ? fullText[start - 1] : '';
  const nextChar = end < fullText.length ? fullText[end] : '';
  if (prevChar === '.' || prevChar === '/' || prevChar === '\\' || nextChar === '/' || prevChar === '@') {
    return true;
  }
  // Skip all-uppercase short acronyms (2-5 chars like BPM, DAW, VST, AI, USA)
  if (/^[A-Z]{2,5}$/.test(word)) return true;
  // Skip model slugs like gemini-4-hydrogen
  if (/^(gemini|gpt|qwen|llama|claude|gemma|mistral|deepseek)/i.test(word)) return true;
  return false;
}

export function damerauLevenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  if (Math.abs(m - n) > 3) return Math.abs(m - n);
  const d: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = 0; i <= m; i++) d[i][0] = i;
  for (let j = 0; j <= n; j++) d[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let val = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        val = Math.min(val, d[i - 2][j - 2] + 1);
      }
      d[i][j] = val;
    }
  }
  return d[m][n];
}

function matchReplacementCase(original: string, target: string): string {
  if (!original || !target) return target;
  if (original.length >= 2 && original === original.toUpperCase() && /[A-Z]/.test(original)) {
    return target.toUpperCase();
  }
  if (/^[A-Z]/.test(original) && target[0] && target[0] === target[0].toLowerCase()) {
    // Keep lowercase unless target intentionally starts uppercase like "I'm"
    return target[0].toUpperCase() + target.slice(1);
  }
  return target;
}

function collapseDoubles(s: string): string {
  return s.replace(/(.)\1+/g, '$1');
}

export function findLocalCorrectionAndSuggestions(
  rawWord: string,
  contextBefore = '',
  contextAfter = '',
  limit = 7
): { autoCorrect: string | null; suggestions: string[] } {
  const trimmed = String(rawWord || '').trim().replace(/’/g, "'");
  if (!trimmed) return { autoCorrect: null, suggestions: [] };
  const low = trimmed.toLowerCase();

  // Custom-added permanent dictionary words always take priority over COMMON_TYPOS
  if (isWordInCustomDictionary(low)) {
    const siblings = findContextualAlternatives(low, contextBefore, contextAfter, limit).map((w) =>
      matchReplacementCase(trimmed, w)
    );
    return { autoCorrect: null, suggestions: siblings };
  }

  // Exact curated typo check
  const directTypo = COMMON_TYPOS[low];
  if (directTypo) {
    const cased = matchReplacementCase(trimmed, directTypo);
    const rest = findFuzzyCandidates(low, contextBefore, contextAfter, limit)
      .map((w) => matchReplacementCase(trimmed, w))
      .filter((w) => w.toLowerCase() !== cased.toLowerCase());
    return {
      autoCorrect: cased,
      suggestions: [cased, ...rest].slice(0, limit),
    };
  }

  const valid = isKnownDictionaryWord(low);
  if (valid) {
    // Word is spelled cleanly — offer contextual prefix/sibling variants for Notepad-like "Spelling" replace-on-click
    const siblings = findContextualAlternatives(low, contextBefore, contextAfter, limit).map((w) =>
      matchReplacementCase(trimmed, w)
    );
    return { autoCorrect: null, suggestions: siblings };
  }

  // Fuzzy + partial completion candidates
  const ranked = findFuzzyCandidates(low, contextBefore, contextAfter, limit);
  let autoCorrect: string | null = null;
  if (ranked.length > 0 && low.length >= 4) {
    const top = ranked[0];
    const d1 = damerauLevenshtein(low, top);
    const collapsedSame = collapseDoubles(low) === collapseDoubles(top);
    const second = ranked[1];
    const d2 = second ? damerauLevenshtein(low, second) : 99;
    // Immediate Spacebar autocorrect when edit distance is 1 (or doubled-letter typo) and unambiguously dominant
    if ((d1 === 1 && (d2 > 1 || collapsedSame)) || (collapsedSame && d1 <= 2)) {
      autoCorrect = matchReplacementCase(trimmed, top);
    }
  }
  return {
    autoCorrect,
    suggestions: ranked.map((w) => matchReplacementCase(trimmed, w)).slice(0, limit),
  };
}

function scoreContextRelevance(candidate: string, contextBefore: string, contextAfter: string): number {
  const ctx = `${contextBefore} ${contextAfter}`.toLowerCase();
  if (!ctx.trim()) return 0;
  let bonus = 0;
  // Boost words that share suffix/rhyme with nearby words in lyrics or match common phrases
  const prevWordMatch = contextBefore.trim().toLowerCase().match(/([a-z']+)$/);
  const prevWord = prevWordMatch ? prevWordMatch[1] : '';
  if (prevWord === 'i' && (candidate === 'am' || candidate === 'feel' || candidate === 'know' || candidate === 'love')) bonus += 0.4;
  if ((prevWord === 'the' || prevWord === 'a' || prevWord === 'my' || prevWord === 'your') && candidate.endsWith('s') === false) bonus += 0.15;
  if (ctx.includes(candidate)) bonus += 0.2;
  return bonus;
}

function findFuzzyCandidates(low: string, contextBefore: string, contextAfter: string, limit: number): string[] {
  const candidates: Array<{ word: string; score: number }> = [];
  const minLen = Math.max(2, low.length - 2);
  const maxLen = Math.min(20, low.length + (low.length <= 5 ? 4 : 3));
  const collapsedQuery = collapseDoubles(low);

  for (let len = minLen; len <= maxLen; len++) {
    const bucket = VALID_WORDS_BY_LENGTH.get(len);
    if (!bucket) continue;
    for (let i = 0; i < bucket.length; i++) {
      const w = bucket[i];
      if (w === low) continue;
      // Fast filter: first letter or edit-distance prefix
      const isPrefix = low.length >= 2 && w.startsWith(low);
      if (isPrefix) {
        const prefixPenalty = (w.length - low.length) * 0.35;
        const ctxBonus = scoreContextRelevance(w, contextBefore, contextAfter);
        candidates.push({ word: w, score: 0.7 + prefixPenalty - ctxBonus });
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
        score -= scoreContextRelevance(w, contextBefore, contextAfter);
        candidates.push({ word: w, score });
      }
    }
  }

  candidates.sort((a, b) => a.score - b.score || a.word.length - b.word.length);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const c of candidates) {
    if (!seen.has(c.word)) {
      seen.add(c.word);
      out.push(c.word);
      if (out.length >= limit) break;
    }
  }
  return out;
}

function findContextualAlternatives(low: string, contextBefore: string, contextAfter: string, limit: number): string[] {
  const out: string[] = [];
  const seen = new Set<string>([low]);
  const pushIfValid = (w: string) => {
    const c = w.toLowerCase();
    if (!seen.has(c) && VALID_WORD_SET.has(c)) {
      seen.add(c);
      out.push(c);
    }
  };
  // Longer prefix completions (helpful when user hasn't finished typing a full word like "night" -> "nightmare" / "nights")
  const prefixes = [low + 's', low + 'es', low + 'ed', low + 'ing', low + 'ly', low + 'er', low + 'ful', low + 'less'];
  for (const p of prefixes) pushIfValid(p);

  for (let len = low.length + 1; len <= Math.min(18, low.length + 6); len++) {
    const bucket = VALID_WORDS_BY_LENGTH.get(len);
    if (!bucket) continue;
    for (const w of bucket) {
      if (w.startsWith(low)) {
        pushIfValid(w);
        if (out.length >= limit) return out;
      }
    }
  }

  // Fallback close orthographic / rhyming siblings
  const near = findFuzzyCandidates(low, contextBefore, contextAfter, limit);
  for (const w of near) pushIfValid(w);
  return out.slice(0, limit);
}

export interface WordSpanAtOffset {
  word: string;
  start: number;
  end: number;
  contextBefore: string;
  contextAfter: string;
}

const WORD_CHAR_RE = /[A-Za-z0-9'’_-]/;
const TOKEN_GLOBAL_RE = /[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*/g;

export function extractWordAtPosition(text: string, rawOffset: number): WordSpanAtOffset | null {
  const s = String(text || '');
  if (!s) return null;
  let pos = Math.max(0, Math.min(s.length, Number.isFinite(rawOffset) ? rawOffset : 0));
  // If cursor sits right after a word boundary, look one char left if left is a word char
  if (pos > 0 && (pos === s.length || !WORD_CHAR_RE.test(s[pos])) && WORD_CHAR_RE.test(s[pos - 1])) {
    pos -= 1;
  }
  if (!WORD_CHAR_RE.test(s[pos] || '')) return null;
  let start = pos;
  while (start > 0 && WORD_CHAR_RE.test(s[start - 1])) start--;
  let end = pos + 1;
  while (end < s.length && WORD_CHAR_RE.test(s[end])) end++;

  while (start < end && (s[start] === '-' || s[start] === "'" || s[start] === '’')) start++;
  while (end > start && (s[end - 1] === '-' || s[end - 1] === "'" || s[end - 1] === '’')) end--;
  if (end <= start) return null;

  const word = s.slice(start, end);
  return {
    word,
    start,
    end,
    contextBefore: s.slice(Math.max(0, start - 140), start),
    contextAfter: s.slice(end, Math.min(s.length, end + 140)),
  };
}

export function scanTextMisspellings(
  text: string,
  aiCache?: Map<string, AiSpellCacheEntry>,
  ignoredWords?: Set<string>
): SpellSpan[] {
  const s = String(text || '');
  if (!s.trim()) return [];
  const spans: SpellSpan[] = [];
  TOKEN_GLOBAL_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = TOKEN_GLOBAL_RE.exec(s)) !== null) {
    const word = match[0];
    const start = match.index;
    const end = start + word.length;
    if (shouldSkipSpellToken(word, s, start, end)) continue;
    const low = word.replace(/’/g, "'").toLowerCase();
    if (ignoredWords?.has(low) || isWordInCustomDictionary(low)) continue;

    const cached = aiCache?.get(low);
    if (cached) {
      if (cached.isValid) continue;
      if (cached.suggestions && cached.suggestions.length > 0) {
        spans.push({
          word,
          start,
          end,
          suggestions: cached.suggestions.map((w) => matchReplacementCase(word, w)),
          autoCorrect: cached.autoCorrect ? matchReplacementCase(word, cached.autoCorrect) : null,
        });
        continue;
      }
    }

    if (COMMON_TYPOS[low] || !isKnownDictionaryWord(low)) {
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

export function trySpacebarAutocorrect(
  prevText: string,
  nextText: string,
  caretPos: number,
  aiCache: Map<string, AiSpellCacheEntry>,
  ignoredWords?: Set<string>
): AutocorrectResult | null {
  if (!nextText || caretPos <= 1) return null;
  // Trigger only when user inserted whitespace or terminal punctuation immediately after a word
  if (nextText.length < prevText.length) return null;
  const insertedCount = nextText.length - prevText.length;
  if (insertedCount < 1 || insertedCount > 2) return null;

  const boundaryChar = nextText[caretPos - 1];
  if (!boundaryChar || !/^[\s.,!?;:]$/.test(boundaryChar)) return null;

  const span = extractWordAtPosition(nextText, caretPos - 2);
  if (!span || span.end !== caretPos - 1) return null;
  if (shouldSkipSpellToken(span.word, nextText, span.start, span.end)) return null;

  const low = span.word.replace(/’/g, "'").toLowerCase();
  if (ignoredWords?.has(low) || isWordInCustomDictionary(low)) return null;

  // 1. Check AI cache autoCorrect first
  let replacement: string | null = null;
  const cached = aiCache.get(low);
  if (cached?.isValid) return null;
  if (cached?.autoCorrect && cached.autoCorrect.toLowerCase() !== low) {
    replacement = matchReplacementCase(span.word, cached.autoCorrect);
  }

  // 2. Fallback to instant deterministic typo map / unambiguous Levenshtein=1 match
  if (!replacement) {
    const local = findLocalCorrectionAndSuggestions(span.word, span.contextBefore, span.contextAfter, 5);
    if (local.autoCorrect && local.autoCorrect.toLowerCase() !== low) {
      replacement = local.autoCorrect;
    }
  }

  if (!replacement) return null;
  const nextVal = nextText.slice(0, span.start) + replacement + nextText.slice(span.end);
  const delta = replacement.length - span.word.length;
  return {
    nextText: nextVal,
    nextCaret: caretPos + delta,
    replacedWord: span.word,
    replacement,
    wordStart: span.start,
    wordEnd: span.start + replacement.length,
  };
}
