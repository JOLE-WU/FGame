#!/usr/bin/env node
/**
 * Build the "PC 移植 iOS" catalogue snapshot (data/pc-ports.json).
 *
 * Pipeline (all public endpoints, no API keys):
 *   1. HARVEST  Apple iTunes Search/Lookup: enumerate App Store software by PC-oriented
 *               developers/publishers (attribute=softwareDeveloper → artistId → lookup)
 *               plus direct title searches for well-known PC franchises. Cached in /tmp/pcport2/apps.json.
 *   2. MATCH    CheapShark /games?title= → Steam AppID, verified against Steam appdetails name.
 *   3. VERIFY   Steam appdetails: PC release date must not be later than the iOS port
 *               (mobile-first games are dropped), no soundtracks/DLC/betas.
 *   4. REVIEWS  CheapShark /deals?steamAppID=…&storeID=1 → Steam review summary.
 *   5. WRITE    data/pc-ports.json (same schema the app already consumes).
 *
 * Usage: node scripts/build-pc-ports.mjs [--stage=harvest|match|all] [--only=term1,term2]
 */
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const OUT = path.join(ROOT, "data", "pc-ports.json");
// 持久化缓存（原先在 /tmp/pcport2）：每日后台任务要复用前一天的搜索结果 /
// Steam 核验结果，/tmp 在容器重建后会清空，放回 data/ 下（已 gitignore）。
const CACHE_DIR = process.env.FGAME_PCPORT_CACHE || path.join(ROOT, "data", "pcport-cache");
fs.mkdirSync(CACHE_DIR, { recursive: true });
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36";
const CHEAP_UA = "FGameCatalogue/1.0 (https://github.com/JOLE-WU/FGame)";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? null;
const STAGE = arg("stage") || "all";
const SKIP_NEW_SEARCH = arg("skipnew") === "1";
const SKIP_NEW_REVIEWS = arg("noreviews") === "1";
const REFRESH_ITUNES = arg("refresh") === "1";
const ONLY = arg("only")?.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean) || null;

// ---------- persistent JSON cache ----------
function loadJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(path.join(CACHE_DIR, file), "utf8")); } catch { return fallback; }
}
function saveJson(file, data) {
  fs.writeFileSync(path.join(CACHE_DIR, file), JSON.stringify(data));
}

// ---------- HTTP with retries ----------
async function getJson(url, { headers = {}, retries = 3, timeout = 20000 } = {}) {
  let last;
  for (let i = 0; i <= retries; i++) {
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), timeout);
      const res = await fetch(url, { signal: ctrl.signal, headers: { "User-Agent": UA, ...headers } });
      clearTimeout(t);
      if (!res.ok) throw new Error("HTTP " + res.status);
      return await res.json();
    } catch (e) {
      last = e;
      if (i < retries) await sleep(1200 + i * 2200);
    }
  }
  throw last;
}

// ---------- curated seeds: hand-verified (Steam AppID ↔ App Store trackId) ----------
const SEEDS = [
  { steamAppId: 105600, trackId: 640364616 }, // Terraria
  { steamAppId: 413150, trackId: 1406710800 }, // Stardew Valley
  { steamAppId: 945360, trackId: 1351168404 }, // Among Us!
  { steamAppId: 346110, trackId: 6639622324 }, // ARK: Ultimate Mobile Edition
  { steamAppId: 264710, trackId: 6478639011 }, // Subnautica
  { steamAppId: 275850, trackId: 1615755735 }, // No Man's Sky
  { steamAppId: 250900, trackId: 1069549814 }, // The Binding of Isaac: Rebirth
  { steamAppId: 1794680, trackId: 6444525702 }, // Vampire Survivors
  { steamAppId: 289070, trackId: 1235863443 }, // Sid Meier's Civilization® VI
  { steamAppId: 2379780, trackId: 6502453075 }, // Balatro
  { steamAppId: 435150, trackId: 1458655678 }, // Divinity - Original Sin 2
  { steamAppId: 646570, trackId: 1491530147 }, // Slay the Spire
  { steamAppId: 2050650, trackId: 6462360082 }, // Resident Evil 4
  { steamAppId: 1196590, trackId: 6450980545 }, // Resident Evil Village
  { steamAppId: 268500, trackId: 1288508230 }, // XCOM 2 Collection
  { steamAppId: 588650, trackId: 1389752090 }, // Dead Cells
  { steamAppId: 3590, trackId: 893677096 }, // Plants vs. Zombies™
  { steamAppId: 240720, trackId: 1319618742 }, // Getting Over It
  { steamAppId: 1942280, trackId: 6445884925 }, // Brotato
  { steamAppId: 219740, trackId: 1012298403 }, // Don't Starve: Pocket Edition
  { steamAppId: 477160, trackId: 1438091392 }, // Human: Fall Flat
  { steamAppId: 683320, trackId: 1445379072 }, // GRIS
  { steamAppId: 214490, trackId: 1573029040 }, // Alien: Isolation
  { steamAppId: 207610, trackId: 524731580 }, // Walking Dead: The Game
  { steamAppId: 304430, trackId: 1201642309 }, // Playdead's INSIDE
  { steamAppId: 282070, trackId: 982175678 }, // This War of Mine
  { steamAppId: 32370, trackId: 611436052 }, // Star Wars™: KOTOR
  { steamAppId: 1850570, trackId: 6449748961 }, // DEATH STRANDING DIRECTOR'S CUT
  { steamAppId: 206440, trackId: 1159700098 }, // 去月球-To the Moon
  { steamAppId: 424840, trackId: 1620883955 }, // Little Nightmares
  { steamAppId: 208580, trackId: 963230767 }, // Star Wars™: KOTOR II
  { steamAppId: 107100, trackId: 1467063160 }, // Bastion
  { steamAppId: 237930, trackId: 948857526 }, // Transistor
  { steamAppId: 12200, trackId: 1148321705 }, // Bully: Anniversary Edition
  { steamAppId: 48000, trackId: 656951157 }, // Playdead's LIMBO
  { steamAppId: 554620, trackId: 1293250289 }, // Life is Strange: Before Storm
  { steamAppId: 736260, trackId: 1517281887 }, // Baba Is You
  { steamAppId: 590380, trackId: 1616542180 }, // Into the Breach
  { steamAppId: 247080, trackId: 6502583855 }, // Crunchyroll: NecroDancer
  { steamAppId: 666140, trackId: 1555184523 }, // My Time at Portia
  { steamAppId: 257850, trackId: 1453875289 }, // Hyper Light Drifter
  { steamAppId: 787480, trackId: 1621065119 }, // Ace Attorney Trilogy
  { steamAppId: 228280, trackId: 515114051 }, // Baldur's Gate
  { steamAppId: 210970, trackId: 1230231705 }, // The Witness
  { steamAppId: 2138710, trackId: 6762813110 }, // Sifu
  { steamAppId: 475150, trackId: 1424977227 }, // Titan Quest HD
  { steamAppId: 12140, trackId: 512142109 }, // Max Payne Mobile
  { steamAppId: 237990, trackId: 911006986 }, // Banner Saga
  { steamAppId: 377840, trackId: 1041260001 }, // FINAL FANTASY Ⅸ
  { steamAppId: 287980, trackId: 837860959 }, // Mini Metro
  { steamAppId: 985890, trackId: 1601446687 }, // Streets of Rage 4
  { steamAppId: 388880, trackId: 1613438096 }, // OXENFREE: Netflix Edition
  { steamAppId: 257350, trackId: 633625517 }, // Baldur's Gate II: EE
  { steamAppId: 12120, trackId: 763692274 }, // Grand Theft Auto: San Andreas
  { steamAppId: 221260, trackId: 590250573 }, // Little Inferno HD
  { steamAppId: 319630, trackId: 1180101534 }, // Life Is Strange
  { steamAppId: 704450, trackId: 1466096721 }, // Neverwinter Nights
  { steamAppId: 40700, trackId: 459189186 }, // Machinarium
  { steamAppId: 3035570, trackId: 6472704261 }, // Assassin's Creed Mirage
  { steamAppId: 4560, trackId: 1464645812 }, // Company of Heroes
  { steamAppId: 12110, trackId: 578448682 }, // Grand Theft Auto: Vice City
  { steamAppId: 12100, trackId: 479662730 }, // Grand Theft Auto III
  { steamAppId: 466300, trackId: 1138916291 }, // Planescape: Torment
  { steamAppId: 22000, trackId: 6443476726 }, // World of Goo Remastered
  { steamAppId: 322190, trackId: 1093396572 }, // SteamWorld Heist
  { steamAppId: 321800, trackId: 909472985 }, // Icewind Dale
  { steamAppId: 7110, trackId: 1108475553 }, // Jade Empire™: Special Edition
  { steamAppId: 1209490, trackId: 6504852864 }, // Exit the Gungeon
  { steamAppId: 39140, trackId: 1021566244 }, // FINAL FANTASY VII
  { steamAppId: 1296830, trackId: 6447508479 }, // Warm Snow
  { steamAppId: 255220, trackId: 1179421849 }, // GRID™ Autosport
  { steamAppId: 4760, trackId: 1106831630 }, // ROME: Total War
  { steamAppId: 291550, trackId: 1491520571 }, // Brawlhalla
  { steamAppId: 230410, trackId: 1520001008 }, // Warframe
  { steamAppId: 606150, trackId: 1612148433 }, // Moonlighter Netflix Edition
];

// ---------- developer / publisher names worth enumerating ----------
const ARTISTS = [
  // dedicated porting studios
  "Feral Interactive", "Aspyr Media", "Playdigious", "Beamdog", "Dotemu", "Blitworks",
  "Noodlecake", "Abylight", "HandyGames", "Tribute Games", "Yacht Club Games", "Panic",
  "Campo Santo", "Finji", "Playdead", "Supergiant Games", "Motion Twin", "ConcernedApe",
  "Re-Logic", "Chucklefish", "Klei Entertainment", "Coffee Stain", "No More Robots",
  "Raw Fury", "Annapurna Interactive", "Devolver Digital", "Team17", "Curve Games",
  "505 Games", "Focus Entertainment", "Deep Silver", "Prime Matter", "Plug In Digital",
  "Digerati", "Fellow Traveller", "tinyBuild", "Humble Games", "Skybound", "Akupara Games",
  "Whitethorn Games", "Armor Games", "Hooded Horse", "Paradox Interactive",
  // AAA publishers
  "Rockstar Games", "2K", "Ubisoft", "Electronic Arts", "Square Enix", "CAPCOM", "SEGA",
  "Bandai Namco", "Warner Bros", "Netflix", "Bethesda Softworks", "Xbox Game Studios",
  "THQ Nordic", "Saber Interactive", "Gearbox Software", "WB Games", "CD PROJEKT",
  "Bohemia Interactive", "Wargaming", "Gaijin Entertainment", "Dovetail Games",
  "Frontier Developments", "Giants Software", "astragon", "Daedalic", "Microids",
  "Kalypso", "Frictional Games", "Bloober Team", "Techland", "11 bit studios",
  "Rebellion", "Remedy", "IO Interactive", "Nacon", "Mojang", "Telltale", "Skybound Games",
  // Japanese publishers / porting labels
  "SNK", "KONAMI", "TAITO", "NIS America", "Nippon Ichi Software", "Spike Chunsoft",
  "Aksys Games", "XSEED Games", "Idea Factory", "Arc System Works", "PlatinumGames",
  "Grasshopper Manufacture", "Level-5", "Atlus", "Koei Tecmo", "MAGES.", "Prototype",
  "Shiravune", "Aniplex", "Nintendo", "Pokémon", "HAL Laboratory", "Cygames",
  // studios with a strong iOS back catalogue
  "Digital Extremes", "Warframe", "Hidden Layer Games", "Ovosonico", "Campo Santo",
  "Studio MDHR", "Maddy Makes Games", "Dodge Roll", "MegaCrit", "Motion Twin",
  "Extremely OK Games", "Team Cherry", "Moon Studios", "Toby Fox", "ConcernedApe",
  "Lucas Pope", "Freebird Games", "DONTNOD", "Quantic Dream", "Supermassive Games",
  "Owlchemy Labs", "Vertigo Games", "Cloudhead Games", "Resolution Games",
];

// ---------- PC classics searched by title (franchises / indies / ports) ----------
const TITLES = [
  "Grand Theft Auto III", "Grand Theft Auto Vice City", "Grand Theft Auto San Andreas",
  "Grand Theft Auto Liberty City Stories", "Grand Theft Auto Chinatown Wars",
  "Bully", "Max Payne", "Max Payne 2", "Manhunt", "Midnight Club",
  "Minecraft", "Terraria", "Stardew Valley", "Don't Starve", "Don't Starve Together",
  "Slay the Spire", "Dead Cells", "Hades", "Bastion", "Transistor", "Pyre",
  "Hollow Knight", "Celeste", "Ori and the Blind Forest", "Ori and the Will of the Wisps",
  "Cuphead", "Undertale", "Deltarune", "Enter the Gungeon", "Exit the Gungeon",
  "The Binding of Isaac", "Risk of Rain", "Risk of Rain 2", "Hotline Miami", "Hotline Miami 2",
  "Katana ZERO", "Dead Estate", "Death's Door", "Cult of the Lamb", "Vampire Survivors",
  "Brotato", "Peglin", "Loop Hero", "Into the Breach", "FTL Faster Than Light",
  "Darkest Dungeon", "Griftlands", "Monster Train", "Inscryption", "Obra Dinn", "Baba Is You",
  "Outer Wilds", "Disco Elysium", "Divinity Original Sin 2", "Baldur's Gate", "Baldur's Gate II",
  "Planescape Torment", "Icewind Dale", "Neverwinter Nights", "Pathfinder Wrath of the Righteous",
  "Pillars of Eternity", "Torment Tides of Numenera", "Wasteland 2", "Wasteland 3",
  "Shadowrun Returns", "Battletech", "XCOM Enemy Unknown", "XCOM Enemy Within",
  "XCOM 2", "Civilization VI", "Civilization V", "Civilization IV", "Civilization Revolution",
  "Alpha Centauri", "Sid Meier's Pirates", "Sid Meier's Railroads", "SimCity", "The Sims 3",
  "The Sims", "Spore", "RollerCoaster Tycoon", "RollerCoaster Tycoon 2", "RollerCoaster Tycoon 3",
  "RollerCoaster Tycoon Classic", "Transport Tycoon", "Theme Park", "Theme Hospital",
  "Dungeon Keeper", "Populous", "Syndicate", "Peter Jackson's King Kong",
  "Star Wars Knights of the Old Republic", "Star Wars Knights of the Old Republic II",
  "Star Wars Jedi Knight", "Star Wars Force Unleashed", "Star Wars Battlefront",
  "Star Wars The Old Republic", "Lego Star Wars", "Jade Empire", "Star Wars Republic Commando",
  "Total War Rome", "Total War Medieval II", "Total War Empire", "Total War Napoleon",
  "Total War Shogun 2", "Total War Attila", "Total War Warhammer", "Total War Three Kingdoms",
  "Rome Total War", "Empire Total War", "Medieval Total War", "Alien Isolation",
  "Hitman Blood Money", "Hitman GO", "Lara Croft GO", "Deus Ex GO", "Hitman Sniper",
  "Tomb Raider", "Rise of the Tomb Raider", "Shadow of the Tomb Raider", "Lara Croft Temple of Osiris",
  "GRID Autosport", "GRID Legends", "GRID", "F1 2016", "F1 2017", "F1 2018", "F1 2019",
  "F1 2020", "F1 2021", "F1 2015", "F1 2014", "F1 Race Stars", "Real Racing 3",
  "BioShock", "Borderlands", "Borderlands 2", "Borderlands 3", "XCOM", "Mafia", "Mafia II",
  "Mafia III", "BioShock 2", "Civilization", "Railroads",
  "Resident Evil 4", "Resident Evil 7", "Resident Evil 8", "Resident Evil Village",
  "Resident Evil 2", "Resident Evil 3", "Resident Evil Revelations", "Resident Evil Mercenaries",
  "Devil May Cry", "Devil May Cry 4", "DmC Devil May Cry", "Street Fighter IV", "Street Fighter IV CE",
  "Mega Man X", "Mega Man", "Monster Hunter", "Monster Hunter Freedom Unite", "Monster Hunter Stories",
  "Ghost Trick", "Ace Attorney", "Apollo Justice", "Dragon's Dogma", "Okami", "Strider",
  "Dragon Quest", "Dragon Quest VIII", "Dragon Quest IV", "Dragon Quest V", "Dragon Quest VI",
  "Dragon Quest Monsters", "Final Fantasy", "Final Fantasy II", "Final Fantasy III", "Final Fantasy IV",
  "Final Fantasy V", "Final Fantasy VI", "Final Fantasy VII", "Final Fantasy VIII", "Final Fantasy IX",
  "Final Fantasy Tactics", "Final Fantasy XV", "Final Fantasy Dimensions", "Final Fantasy Brave Exvius",
  "Chrono Trigger", "Secret of Mana", "Trials of Mana", "Adventures of Mana", "Romancing SaGa",
  "SaGa Frontier", "Valkyrie Profile", "Star Ocean", "The World Ends with You", "Live A Live",
  "Actraiser", "Parasite Eve", "Front Mission", "Mana", "Chrono Cross",
  "Sonic the Hedgehog", "Sonic 2", "Sonic CD", "Sonic 3", "Sonic Mania", "Sonic Racing",
  "Sonic All Stars Racing", "Crazy Taxi", "Jet Set Radio", "Shenmue", "Skies of Arcadia",
  "Phantasy Star", "Shining Force", "Streets of Rage", "Golden Axe", "Altered Beast",
  "Virtua Fighter", "Yakuza", "Super Monkey Ball", "Puyo Puyo", "Football Manager",
  "Company of Heroes", "Total War", "Two Point Hospital", "Two Point Campus",
  "Dragon Ball", "Dragon Ball FighterZ", "Dragon Ball Xenoverse", "Naruto", "One Piece",
  "One Piece Pirate Warriors", "Sword Art Online", "Tales of", "Tekken", "Pac-Man",
  "Dark Souls", "Elden Ring", "Armored Core", "Little Nightmares", "Little Nightmares II",
  "Dragon Ball Z", "Mobile Suit Gundam", "My Hero Academia", "Digimon", "Demon Slayer",
  "Metal Gear", "Metal Gear Solid", "Castlevania", "Contra", "Bomberman", "Frogger",
  "Silent Hill", "Zone of the Enders", "TMNT", "Teenage Mutant Ninja Turtles Shredder's Revenge",
  "Metal Slug", "King of Fighters", "Samurai Shodown", "Garou", "Fatal Fury", "Art of Fighting",
  "SNK", "KOF", "Samurai Shodown", "Metal Slug 3", "Metal Slug 4", "Metal Slug 5",
  "BlazBlue", "Guilty Gear", "Under Night", "Persona", "Shin Megami Tensei", "Catherine",
  "13 Sentinels", "Odin Sphere", "Dragon's Crown", "Muramasa", "GrimGrimoire",
  "Disgaea", "Danganronpa", "Zero Escape", "AI Somnium Files", "Steins Gate", "428 Shibuya",
  "Ys", "Legend of Heroes", "Trails", "Zwei", "Xanadu",
  "Stardew", "Terraria", "Starbound", "Core Keeper", "Necesse", "Forager", "Dinkum",
  "My Time at Portia", "My Time at Sandrock", "Graveyard Keeper", "Kynseed", "Sun Haven",
  "Harvest Moon", "Story of Seasons", "Rune Factory", "Animal Crossing",
  "Prison Architect", "Theme Hospital", "Project Hospital", "RimWorld", "Oxygen Not Included",
  "Factorio", "Mindustry", "Satisfactory", "Shapez", "Mini Motorways", "Mini Metro",
  "Cities Skylines", "Transport Fever", "Train Sim World", "Farming Simulator",
  "Truck Simulator", "Euro Truck Simulator", "American Truck Simulator", "Bus Simulator",
  "Car Mechanic Simulator", "House Flipper", "PowerWash Simulator", "Lawn Mowing Simulator",
  "Goat Simulator", "Surgeon Simulator", "Human Fall Flat", "Gang Beasts", "Party Animals",
  "Fall Guys", "Rocket League", "Among Us", "Goose Goose Duck", "Project Winter",
  "Overcooked", "Overcooked 2", "Moving Out", "Unrailed", "Lovers in a Dangerous Spacetime",
  "Castle Crashers", "BattleBlock Theater", "Pit People", "Alien Hominid",
  "Broforce", "Expendabros", "Ronin", "Duck Game", "TowerFall", "Nidhogg",
  "Ultimate Chicken Horse", "Stick Fight", "Duck Game", "Super Bunny Man", "Golf With Your Friends",
  "Worms", "Worms WMD", "Worms Armageddon", "ShellShock Live", "Broken Arrow",
  "Limbo", "Inside", "Little Nightmares", "Very Little Nightmares", "Oxenfree", "Oxenfree II",
  "Firewatch", "Gone Home", "What Remains of Edith Finch", "The Vanishing of Ethan Carter",
  "The Walking Dead", "The Wolf Among Us", "Batman The Telltale Series", "Tales from the Borderlands",
  "Life is Strange", "Life is Strange Before the Storm", "Life is Strange 2", "True Colors",
  "Beyond Two Souls", "Heavy Rain", "Detroit Become Human", "Until Dawn", "The Quarry",
  "Dark Pictures", "Man of Medan", "Little Hope", "House of Ashes", "The Devil in Me",
  "Until Dawn", "Hidden Agenda", "Erica", "Shattered State",
  "Valiant Hearts", "Rayman", "Rayman Adventures", "Rayman Fiesta Run", "Rayman Jungle Run",
  "Child of Light", "Assassin's Creed", "Assassin's Creed Rebellion", "Assassin's Creed Mirage",
  "Prince of Persia", "Splinter Cell", "Ghost Recon", "Rainbow Six", "Watch Dogs",
  "Far Cry", "The Division", "For Honor", "Might and Magic", "Heroes of Might and Magic",
  "Anno", "Settlers", "Trials", "TrackMania", "Just Dance", "Rabbids",
  "SimCity BuildIt", "FIFA", "Madden", "NBA 2K", "WWE 2K", "UFC", "Need for Speed",
  "Burnout", "Plants vs Zombies", "Plants vs Zombies 2", "Bejeweled", "Peggle", "Zuma",
  "Dragon Age", "Mass Effect", "Dead Space", "Mirror's Edge", "Star Wars", "The Sims FreePlay",
  "Battlefield", "Titanfall", "Apex Legends", "The Crew", "Skate", "SSX", "Dungeon Keeper",
  "Ultima", "Wing Commander", "Command and Conquer", "Red Alert", "Generals",
  "Might and Magic", "Anno 1800", "The Settlers", "Chessmaster", "Monopoly",
  "The Room", "The Room Two", "The Room Three", "The Room 4", "House of Da Vinci",
  "Machinarium", "Samorost", "Botanicula", "Creaks", "Happy Game", "Chuchel",
  "Monument Valley", "Monument Valley 2", "Alto", "Alto's Odyssey", "Alto's Adventure",
  "BADLAND", "Leo's Fortune", "Oceanhorn", "Oceanhorn 2", "Swordigo", "Wayward Souls",
  "Impossible Game", "Geometry Dash", "Super Meat Boy", "Super Meat Boy Forever",
  "Braid", "Fez", "The Witness", "Portal", "Portal 2", "Half-Life", "Half-Life 2",
  "Team Fortress", "Counter-Strike", "Dota", "Left 4 Dead", "Garry's Mod",
  "Fallout", "Fallout Shelter", "The Elder Scrolls", "Skyrim", "Oblivion", "Morrowind",
  "Doom", "Doom Eternal", "Wolfenstein", "Quake", "Rage", "Prey", "Dishonored",
  "The Evil Within", "Ghostwire", "Hi-Fi Rush", "Deathloop",
  "Sekiro", "Dark Souls", "Elden Ring", "Bloodborne", "Demon's Souls", "Armored Core VI",
  "Monster Hunter World", "Monster Hunter Rise", "Monster Hunter Generations",
  "Street Fighter V", "Street Fighter 6", "Marvel vs Capcom", "Capcom Fighting Collection",
  "Dead Rising", "Lost Planet", "Dragon's Dogma 2", "Pragmata", "Kunitsu-Gami",
  "Mega Man 11", "Mega Man Legacy Collection", "Mega Man Battle Network",
  "The Witcher", "The Witcher 2", "The Witcher 3", "Cyberpunk 2077", "Gwent",
  "Thronebreaker", "Metro 2033", "Metro Last Light", "Metro Exodus",
  "S.T.A.L.K.E.R.", "Cossacks", "Mount and Blade", "Kingdom Come",
  "Frostpunk", "This War of Mine", "Anomaly", "Beat Cop", "Moonlighter", "Children of Morta",
  "Indivisible", "Bloodstained", "Shantae", "Shovel Knight", "Axiom Verge", "Blasphemous",
  "Salt and Sanctuary", "Death's Gambit", "Grime", "Ender Lilies", "Tails of Iron",
  "Nine Sols", "Bo Path of the Teal Lotus", "Hollow Knight Silksong",
  "Ori", "Cuphead", "Shovel Knight Pocket Dungeon", "Shovel Knight Dig",
  "Minecraft Dungeons", "Minecraft Earth", "Minecraft Legends", "Terraria", "Trove",
  "Roblox", "Fortnite", "Payload", "PUBG", "Call of Duty", "Warzone",
  "Genshin Impact", "Honkai", "Fortnite", "Free Fire",
  "SteamWorld Dig", "SteamWorld Dig 2", "SteamWorld Heist", "SteamWorld Quest",
  "Guacamelee", "Rogue Legacy", "Spelunky", "Downwell", "Enter the Gungeon", "Exit the Gungeon",
  "Nuclear Throne", "Crypt of the NecroDancer", "NecroDancer", "Rhythm Doctor",
  "A Hat in Time", "Psychonauts", "Broken Age", "Grim Fandango", "Day of the Tentacle",
  "Full Throttle", "Monkey Island", "Sam & Max", "Thimbleweed Park", "Return to Monkey Island",
  "Deponia", "Edna", "Runaway", "Syberia", "Broken Sword", "Gabriel Knight",
  "Myst", "Riven", "The 7th Guest", "The Witness", "Talos Principle", "Antichamber",
  "Superliminal", "Manifold Garden", "Moncage", "Gorogoa", "Florence", "Journey",
  "Flower", "Flow", "Sky: Children of the Light", "Abzu", "Gris", "The Artful Escape",
  "Sayonara Wild Hearts", "Thumper", "Tetris Effect", "Rez Infinite", "Beat Saber",
  "Moss", "Moss Book II", "I Expect You to Die", "Keep Talking and Nobody Explodes",
  "Job Simulator", "Vacation Simulator", "Superhot", "SUPERHOT", "Pistol Whip",
  "Eleven Table Tennis", "Walkabout Mini Golf", "Townsmen VR", "Demeo",
  "Bridge Constructor", "Poly Bridge", "Besiege", "Turmoil", "Opus Magnum",
  "SpaceChem", "Infinifactory", "TIS-100", "Shenzhen IO", "Exapunks",
  "Antimatter Dimensions", "Cookie Clicker", "Clicker Heroes", "AdVenture Capitalist",
  "Melvor Idle", "Idle Champions", "NGU Idle", "Torn", "Mythic Manor",
  "Warframe", "Destiny", "Destiny 2", "Path of Exile", "Diablo", "Diablo Immortal",
  "Warcraft", "World of Warcraft", "Hearthstone", "StarCraft", "Overwatch",
  "League of Legends", "Valorant", "Legends of Runeterra", "Teamfight Tactics",
  "Dota Underlords", "Artifact", "CS", "CS2",
  "Brawlhalla", "Rivals of Aether", "Smash", "MultiVersus", "Nickelodeon All-Star Brawl",
  "Skullgirls", "Them's Fightin' Herds", "Divekick", "Footsies", "Street Fighter",
  "Mortal Kombat", "Injustice", "Killer Instinct", "Dragon Ball FighterZ",
  "Guilty Gear Strive", "BlazBlue Entropy Effect", "Under Night In-Birth",
  "Granblue Fantasy Versus", "Persona 4 Arena", "Melty Blood",
  "Ace Attorney Trilogy", "Apollo Justice Trilogy", "Great Ace Attorney", "Ghost Trick",
  "Zero Escape", "Danganronpa", "Steins Gate", "Chaos Child", "Muv-Luv",
  "Clannad", "Kanon", "Air", "Little Busters", "Summer Pockets", "Planetarian",
  "Tsukihime", "Fate Stay Night", "Witch on the Holy Night", "Mahoyo",
  "Coffee Talk", "VA-11 Hall-A", "Red Strings Club", "Neo Cab", "Hypnospace Outlaw",
  "Papers Please", "Return of the Obra Dinn", "Case of the Golden Idol",
  "Her Story", "Telling Lies", "Immortality", "Erica", "Late Shift",
  "Thimbleweed", "Unavowed", "Wadjet Eye", "Blackwell", "Gemini Rue", "Resonance",
  "Shardlight", "Technobabylon", "Primordia", "The Blackwell Epiphany",
  "Beneath a Steel Sky", "Loom", "Zak McKracken", "Maniac Mansion",
  "Commander Keen", "Duke Nukem", "Shadow Warrior", "Blood", "Postal",
  "Serious Sam", "Painkiller", "Croteam", "Talos Principle 2",
  "Worms", "Lemmings", "Cannon Fodder", "Sensible Soccer", "Alien Breed",
  "Speedball", "Chaos Engine", "Beneath a Steel Sky",
  "Elite", "Frontier", "Elite Dangerous", "EVE Echoes", "EVE Online",
  "Homeworld", "Company of Heroes", "Warhammer 40,000", "Dawn of War",
  "Battlefleet Gothic", "Space Hulk", "Blood Bowl", "Necromunda",
  "Xenoblade", "Octopath Traveler", "Bravely Default", "Triangle Strategy",
  "Live a Live", "Harvestella", "Various Daylife", "Diofield Chronicle",
  "Star Ocean Second Story R", "Valkyrie Elysium", "Tactics Ogre", "Ogre Battle",
  "Final Fantasy Tactics Advance", "Final Fantasy Crystal Chronicles",
  "Kingdom Hearts", "Kingdom Hearts Union", "Theatrhythm", "Dissidia",
  "World of Final Fantasy", "Final Fantasy VII Ever Crisis", "Crisis Core",
  "Parasite Eve", "Ehrgeiz", "Tobal", "Bushido Blade", "Xenogears", "Chrono Trigger",
  "Secret of Evermore", "Illusion of Gaia", "Terranigma", "Soul Blazer",
  "ActRaiser", "Robotrek", "E.V.O.", "Quintet",
  "Ys Origin", "Ys I", "Ys II", "Ys Chronicles", "Ys Memoire", "Ys VIII",
  "Trails in the Sky", "Trails of Cold Steel", "Trails from Zero", "Trails to Azure",
  "The Legend of Heroes", "Tokyo Xanadu", "Gurumin", "Zwei The Arges Adventure",
  "Xanadu Next", "Brandish", "Sorcerian", "Dragon Slayer",
  "Disgaea 1", "Disgaea 4", "Disgaea 5", "Disgaea 6", "Disgaea 7", "Prinny",
  "La Pucelle", "Makai Kingdom", "Phantom Brave", "Rhapsody",
  "Danganronpa V3", "Danganronpa 2", "Ultra Despair", "Rain Code",
  "Ace Combat", "Katamari", "Mr Driller", "Taiko", "Soulcalibur", "Tekken 7",
  "Dragon Ball Xenoverse 2", "Dragon Ball Legends", "One Piece Bounty Rush",
  "Naruto Shippuden", "Bleach", "Jujutsu Kaisen", "Demon Slayer Hinokami",
  "Sword Art Online Integral Factor", "Sword Art Online Alicization",
  "Tales of Crestoria", "Tales of Luminaria", "Tales of Arise",
  "God Eater", "Code Vein", "Scarlet Nexus", "The Idolmaster", "Gundam",
  "Super Robot Wars", "SD Gundam", "Digimon Story", "Digimon Survive",
  "My Hero Academia", "Black Clover", "Fairy Tail", "Seven Deadly Sins",
  "Fire Emblem", "Advance Wars", "Mario Kart", "Super Mario", "Zelda",
  "Pokemon", "Animal Crossing", "Splatoon", "Metroid", "Kirby", "Donkey Kong",
  "Xenoblade Chronicles", "Pikmin", "Luigi's Mansion", "Captain Toad",
  "Punch-Out", "Star Fox", "F-Zero", "EarthBound", "Mother",
  "Baldur's Gate 3", "Divinity Original Sin", "Pillars of Eternity II",
  "Pathfinder Kingmaker", "Neverwinter Nights 2", "Icewind Dale II",
  "Star Wars KOTOR", "Star Wars KOTOR II", "Star Wars Galaxy of Heroes",
  "Mass Effect", "Dragon Age Origins", "Jade Empire", "Star Wars Jedi",
  "Knights of the Old Republic", "Republic Commando", "Empire at War",
  "Age of Empires", "Age of Mythology", "Rise of Nations", "Halo", "Gears of War",
  "Forza", "Sea of Thieves", "State of Decay", "Grounded", "Pentiment",
  "Battletoads", "Killer Instinct", "Ori", "Crackdown", "Sunset Overdrive",
  "Quantum Break", "Alan Wake", "Control", "Max Payne", "Deathloop",
  "Dishonored", "Prey", "Fallout 4", "Fallout 3", "Fallout New Vegas", "Skyrim",
  "Oblivion", "Morrowind", "Quake", "Doom", "Rage 2", "Wolfenstein II",
  "The Evil Within 2", "Ghostwire Tokyo", "Hi-Fi Rush", "Redfall", "Starfield",
  "Indiana Jones", "MachineGames", "id Software", "Arkane",
  "Crysis", "Far Cry 3", "Assassin's Creed IV", "Assassin's Creed Unity",
  "Assassin's Creed Odyssey", "Assassin's Creed Origins", "Assassin's Creed Valhalla",
  "Watch Dogs 2", "Rainbow Six Siege", "Ghost Recon Wildlands", "The Division 2",
  "Anno 1800", "The Settlers", "Might and Magic X", "Heroes of Might and Magic III",
  "Splinter Cell Blacklist", "Rayman Legends", "Rayman Origins", "Child of Light",
  "Valiant Hearts", "Grow Home", "Grow Up", "Trials Fusion", "Trackmania Turbo",
  "Just Dance Now", "Rabbids Big Bang", "Hungry Shark", "Assassin's Creed Identity",
  "Assassin's Creed Pirates", "Assassin's Creed Rebellion", "For Honors",
  "Tom Clancy", "Prince of Persia Sands of Time", "Prince of Persia Warrior Within",
  "Prince of Persia Two Thrones", "Prince of Persia 2008", "The Forgotten Sands",
  "Ghost Recon Shadow Wars", "Splinter Cell Conviction", "Splinter Cell Chaos Theory",
  "Beyond Good and Evil", "ZombiU", "From Dust", "Outland", "Babel",
  "I Am Alive", "Blacklist", "Trials Evolution",
];

// =====================================================================
// helpers
// =====================================================================
async function pool(items, concurrency, delayMs, worker) {
  let next = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (true) {
      const i = next++;
      if (i >= items.length) return;
      try { await worker(items[i], i); } catch (e) { console.error("worker err", items[i], e?.message); }
      if (delayMs) await sleep(delayMs);
    }
  });
  await Promise.all(runners);
}

const cleanText = (s) =>
  String(s ?? "")
    .replace(/[™®©℠]/g, " ") // before NFKD: NFKD would spell them out as "TM"/"R"/"(C)"
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[’'`´]/g, "")
    .replace(/&/g, " and ")
    .replace(/\b(netflix|nflx|apple arcade|mobile|ios|ipados|hd)\b/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

const NOISE = new Set([
  "the", "a", "an", "of", "and", "to", "in", "on", "for", "edition", "deluxe", "definitive",
  "remastered", "remaster", "remake", "anniversary", "special", "goty", "complete", "ultimate",
  "gold", "premium", "enhanced", "redux", "free", "lite", "game", "apple", "arcade", "plus",
  "old", "ver", "version",
]);
const tokens = (s) => cleanText(s).split(" ").filter((t) => t && !NOISE.has(t));

function nameSim(a, b) {
  const ta = tokens(a), tb = tokens(b);
  if (!ta.length || !tb.length) return 0;
  const ja = ta.join(" "), jb = tb.join(" ");
  if (ja === jb) return 1;
  // ordered prefix ("steamworld dig" vs "steamworld dig 2" → NOT a prefix because extra token differs; handled by subset below)
  const sa = new Set(ta), sb = new Set(tb);
  const inter = [...sa].filter((t) => sb.has(t)).length;
  const union = new Set([...sa, ...sb]).size;
  const jac = inter / union;
  const shorter = ta.length <= tb.length ? ja : jb;
  const longer = ta.length <= tb.length ? jb : ja;
  // suffix/prefix qualifier: "bully" ⊂ "bully scholarship" but NOT "doom" ⊂ "doom eternal"? allow only if extra tokens look like subtitles? keep strict:
  if (jac >= 0.8) return 0.8 + 0.2 * jac;
  // one extra trailing token typical of subtitle-less iOS names ("hades" vs "hades ii" must NOT match)
  if (longer.startsWith(shorter + " ") && longer.slice(shorter.length).trim().split(" ").length <= 2 && jac >= 0.6) return 0.74;
  return jac * 0.7;
}

const JUNK_STEAM = /(soundtrack|original score|demo\b|playtest|server\b|dedicated|wallpaper|artbook|art book|season pass|upgrade|dlc\b|pack\b|bundle\b|vr\b|benchmark|sdk|editor|creator|companion)/i;

// =====================================================================
// STAGE 1 — harvest App Store software
// =====================================================================
const APPS_FILE = "apps.json";
const itunesCache = loadJson("itunes-cache.json", {});
const itunesStamps = loadJson("itunes-stamps.json", {});
// --refresh=1（每日后台任务用）：同一条查询 20 小时内命中缓存，超过就重拉，
// 这样每天都能看到 App Store 新上架 / 新收录的移植，同一天内重跑又不重复请求。
const ITUNES_FRESH_MS = 20 * 60 * 60 * 1000;
let itunesDirty = 0;
let itunesCacheHits = 0;
const saveItunes = () => {
  itunesDirty = 0;
  saveJson("itunes-cache.json", itunesCache);
  saveJson("itunes-stamps.json", itunesStamps);
};

async function itunes(pathAndQuery) {
  const hit = itunesCache[pathAndQuery];
  const fresh = !REFRESH_ITUNES || Date.now() - (itunesStamps[pathAndQuery] ?? 0) < ITUNES_FRESH_MS;
  if (hit && fresh) { itunesCacheHits++; return hit; }
  const url = "https://itunes.apple.com/" + pathAndQuery;
  let data;
  try {
    data = await getJson(url, { retries: 0, timeout: 12000 });
  } catch (e) {
    if (/HTTP 403|HTTP 429/.test(e.message)) { await sleep(2500); data = await getJson(url, { retries: 0, timeout: 12000 }); }
    else throw e;
  }
  itunesCache[pathAndQuery] = data;
  itunesStamps[pathAndQuery] = Date.now();
  if (++itunesDirty >= 10) saveItunes();
  return data;
}

const slimApp = (x) => ({
  trackId: x.trackId,
  trackName: x.trackName,
  artistName: x.artistName,
  sellerName: x.sellerName ?? x.artistName ?? null,
  artistId: x.artistId ?? null,
  releaseDate: x.releaseDate ?? null,
  price: x.price ?? null,
  formattedPrice: x.formattedPrice ?? null,
  currency: x.currency ?? null,
  artworkUrl100: x.artworkUrl100 ?? x.artworkUrl60 ?? null,
  averageUserRating: x.averageUserRating ?? null,
  userRatingCount: x.userRatingCount ?? null,
  primaryGenreName: x.primaryGenreName ?? null,
  kind: x.kind ?? null,
  supportedDevices: Array.isArray(x.supportedDevices) ? x.supportedDevices.slice(0, 40) : null,
});

// iTunes Search/Lookup also returns Mac App Store listings (kind "mac-software").
// Only native iPhone / iPad apps count as iOS ports.
const isIosApp = (a) => a.kind === "software" && (!a.supportedDevices || a.supportedDevices.some((d) => /^(iPhone|iPad)/.test(d)));

async function harvest() {
  console.log("[harvest] artist discovery …");
  const apps = new Map();
  const artists = new Map(); // artistId -> name
  for (const name of [...new Set(ARTISTS)]) {
    try {
      const h0 = itunesCacheHits;
      const j = await itunes(`search?term=${encodeURIComponent(name)}&entity=software&attribute=softwareDeveloper&limit=50&country=us`);
      const want = cleanText(name).split(" ").filter((t) => t && !["inc", "ltd", "llc", "corporation", "corp", "co", "games", "software", "interactive", "entertainment", "studios", "studio", "media", "digital", "the"].includes(t));
      for (const r of j.results ?? []) {
        const an = cleanText(r.artistName);
        if (want.length && want.every((t) => an.split(" ").includes(t))) artists.set(r.artistId, r.artistName);
      }
      if (h0 === itunesCacheHits) await sleep(280);
    } catch (e) { console.log("  artist search fail", name, e?.message); await sleep(280); }
  }
  console.log("[harvest] artists found:", artists.size);
  for (const [id, name] of artists) {
    try {
      const h0 = itunesCacheHits;
      const j = await itunes(`lookup?id=${id}&entity=software&country=us&limit=200`);
      if (h0 === itunesCacheHits) await sleep(240);
      for (const r of j.results ?? []) {
        if (r.wrapperType === "software" && r.trackId) apps.set(r.trackId, slimApp(r));
      }
    } catch (e) { console.log("  artist lookup fail", name, e?.message); await sleep(240); }
  }
  console.log("[harvest] after artist lookups:", apps.size);

  const titles = [...new Set(TITLES)];
  let done = 0;
  for (const t of titles) {
    try {
      const h0 = itunesCacheHits;
      const j = await itunes(`search?term=${encodeURIComponent(t)}&entity=software&limit=10&country=us`);
      if (h0 === itunesCacheHits) await sleep(240);
      for (const r of j.results ?? []) {
        if (r.trackId && r.artworkUrl100) apps.set(r.trackId, slimApp(r));
      }
    } catch (e) { console.log("  title search fail", t, e?.message); await sleep(1500); }
    if (++done % 100 === 0) console.log("[harvest] titles", done, "/", titles.length, "apps", apps.size);
  }

  // seeds' iOS apps (in case the app is delisted from search but still resolvable via lookup)
  for (const seed of SEEDS) {
    if (apps.has(seed.trackId)) continue;
    try {
      const j = await itunes(`lookup?id=${seed.trackId}&country=us`);
      const r = (j.results ?? [])[0];
      if (r?.trackId) apps.set(r.trackId, slimApp(r));
    } catch { /* ignore */ }
    if (seed.trackId && !itunesCache[`lookup?id=${seed.trackId}&country=us`]) await sleep(200);
  }

  // ---- 榜单发现：付费 / 畅销 / 免费游戏榜 Top 100 ----
  // 新移植（尤其是刚上架的 PC 游戏）会直接冲进付费榜；每天扫一遍这些榜单，
  // 再按 id 补全元数据进候选池，由 build 阶段去和 Steam 交叉核验。
  const chartIds = new Map();
  for (const chart of ["toppaidapplications", "topgrossingapplications", "topfreeapplications"]) {
    try {
      const h0 = itunesCacheHits;
      const j = await itunes(`us/rss/${chart}/limit=100/genre=6014/json`);
      if (h0 === itunesCacheHits) await sleep(240);
      for (const e of j?.feed?.entry ?? []) {
        const id = Number(e?.id?.attributes?.["im:id"] ?? 0);
        if (Number.isFinite(id) && id > 0) chartIds.set(id, e?.["im:name"]?.label ?? "");
      }
    } catch (e) {
      console.log("  chart fail", chart, e?.message);
    }
  }
  const missingChart = [...chartIds.keys()].filter((id) => !apps.has(id));
  console.log("[harvest] chart apps:", chartIds.size, "new to pool:", missingChart.length);
  for (let i = 0; i < missingChart.length; i += 100) {
    try {
      const ids = missingChart.slice(i, i + 100);
      const j = await itunes(`lookup?id=${ids.join(",")}&country=us`);
      for (const r of j.results ?? []) {
        if (r.wrapperType === "software" && r.trackId) apps.set(r.trackId, slimApp(r));
      }
    } catch (e) {
      console.log("  chart lookup fail", e?.message);
    }
  }

  saveItunes();
  saveJson(APPS_FILE, { at: Date.now(), apps: [...apps.values()] });
  console.log("[harvest] total iOS apps:", apps.size);
}

// =====================================================================
// STAGE 2 — match iOS app ↔ Steam AppID
// =====================================================================
const searchCache = loadJson("cheapsearch.json", {});
const steamCache = loadJson("steam-appdetails.json", {});
const reviewCache = loadJson("cheapreviews.json", {});

let csNextSlot = 0;
async function csThrottle() {
  const now = Date.now();
  const at = Math.max(now, csNextSlot);
  csNextSlot = at + 2000; // ≈0.7 req/s — CheapShark throttles bursts (10 req / 10 s) and 429s easily
  if (at > now) await sleep(at - now);
}

async function cheapSharkGames(title) {
  const key = cleanText(title);
  if (Object.prototype.hasOwnProperty.call(searchCache, key)) return searchCache[key];
  if (SKIP_NEW_SEARCH) return null; // finish a build from what is already cached
  let out = [];
  for (let attempt = 0; attempt < 3; attempt++) {
    await csThrottle();
    try {
      const j = await getJson(`https://www.cheapshark.com/api/1.0/games?title=${encodeURIComponent(title)}&limit=25`, {
        headers: { "User-Agent": CHEAP_UA }, retries: 0, timeout: 12000,
      });
      if (Array.isArray(j)) out = j.map((x) => ({ appid: Number(x.steamAppID), title: String(x.external ?? "") })).filter((x) => x.appid);
      searchCache[key] = out;
      saveJson("cheapsearch.json", searchCache);
      return out;
    } catch (e) {
      if (/HTTP 429/.test(e.message)) { await sleep(2500 + attempt * 2000); continue; }
      if (/HTTP 40[0-9]/.test(e.message)) { searchCache[key] = []; saveJson("cheapsearch.json", searchCache); return []; }
      await sleep(1000);
    }
  }
  console.log("  cheapsearch failed after retries:", title);
  return null; // do not cache
}

async function steamDetails(appids) {
  // Steam's appdetails endpoint rejects multi-id batches (HTTP 400); fetch one AppID per request.
  const missing = [...new Set(appids)].filter((id) => !(id in steamCache));
  await pool(missing, 6, 60, async (id) => {
    try {
      const j = await getJson(`https://store.steampowered.com/api/appdetails?appids=${id}&cc=us&l=english`, { retries: 2, timeout: 15000 });
      const r = j?.[String(id)];
      if (r) steamCache[id] = r.success ? r.data : null; // only cache definitive answers (success / not-a-game)
    } catch (e) { /* transient — leave uncached for next run */ }
    saveJson("steam-appdetails.json", steamCache);
  });
  return appids.map((id) => steamCache[id] ?? null);
}

let csReviewSlot = 0;
async function csReviewThrottle() {
  const now = Date.now();
  const at = Math.max(now, csReviewSlot);
  csReviewSlot = at + 3200; // gentle pace: deals endpoint gets throttled fast
  if (at > now) await sleep(at - now);
}

async function cheapReviews(appid) {
  if (appid in reviewCache) return reviewCache[appid];
  if (SKIP_NEW_REVIEWS) return null; // snapshot from cached reviews only
  for (let attempt = 0; attempt < 4; attempt++) {
    await csReviewThrottle();
    try {
      const j = await getJson(`https://www.cheapshark.com/api/1.0/deals?steamAppID=${appid}&storeID=1`, {
        headers: { "User-Agent": CHEAP_UA }, retries: 0, timeout: 9000,
      });
      let out = null;
      const d = Array.isArray(j) ? j[0] : null;
      if (d && d.steamRatingText && d.steamRatingText !== "No user reviews") {
        const pct = Number(String(d.steamRatingPercent ?? "").replace(/[^\d.]/g, ""));
        const count = Number(String(d.steamRatingCount ?? "").replace(/[^\d]/g, ""));
        out = { desc: String(d.steamRatingText).trim(), pct: Number.isFinite(pct) ? Math.round(pct) : null, count: Number.isFinite(count) ? count : null };
      }
      reviewCache[appid] = out;
      saveJson("cheapreviews.json", reviewCache);
      return out;
    } catch (e) {
      if (/HTTP 429/.test(e.message)) { await sleep(20000 + attempt * 15000); continue; }
      if (/HTTP 40[0-9]/.test(e.message)) { reviewCache[appid] = null; saveJson("cheapreviews.json", reviewCache); return null; }
      await sleep(800);
    }
  }
  console.log("  review fetch failed:", appid);
  return null; // not cached → retried next run
}

const toIsoDate = (s) => {
  if (!s) return null;
  const t = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(s) ? s + "T00:00:00Z" : s);
  return Number.isFinite(t) ? new Date(t).toISOString().slice(0, 10) : null;
};

function pickPcFirst(steam, iosRelease) {
  const sr = toIsoDate(steam?.release_date?.date ?? "");
  const ir = toIsoDate(String(iosRelease ?? "").slice(0, 10));
  if (!sr) return { ok: false, why: "no-steam-date" };
  if (!ir) return { ok: true, sr, ir: null };
  const diffDays = (Date.parse(ir) - Date.parse(sr)) / 86400000;
  // iOS release must not precede the PC release by more than ~5 months (mobile-first / simultaneous apps)
  if (diffDays < -150) return { ok: false, why: `mobile-first (PC ${sr} vs iOS ${ir})` };
  return { ok: true, sr, ir };
}

// =====================================================================
// STAGE 3/4 — build snapshot
// =====================================================================
const GENRE_ZH = { Action: "动作", Adventure: "冒险", "Role-Playing": "角色扮演", RPG: "角色扮演", Strategy: "策略", Simulation: "模拟", Indie: "独立", Casual: "休闲", Racing: "竞速", Sports: "体育", "Massively Multiplayer": "大型多人在线", "Early Access": "抢先体验", "Free to Play": "免费" };
const REVIEW_ZH = { "Overwhelmingly Positive": "好评如潮", "Very Positive": "特别好评", Positive: "好评", "Mostly Positive": "多半好评", Mixed: "褒贬不一", "Mostly Negative": "多半差评", Negative: "差评", "Very Negative": "特别差评", "Overwhelmingly Negative": "差评如潮", "No user reviews": "暂无评测" };
const PUBLISHER_BADGES = [
  [/ubisoft|gameloft/i, "育碧"],
  [/electronic arts|\bea\b/i, "EA"],
  [/rockstar/i, "Rockstar"],
  [/\b2k\b|take-two/i, "2K"],
  [/capcom/i, "Capcom"],
  [/\bsega\b/i, "SEGA"],
  [/square enix|taito|eidos/i, "Square Enix"],
  [/bandai namco/i, "万代南梦宫"],
];
const iconUrlOf = (a) => String(a.artworkUrl100 ?? "").replace(/\/\d+x\d+bb\.(jpg|png|webp)$/i, "/200x200bb.$1") || null;

function rankApp(a) {
  let s = 0;
  if (seedByTrack.has(a.trackId)) s += 1000;
  if (!/netflix/i.test(`${a.sellerName} ${a.artistName} ${a.trackName}`)) s += 50;
  if ((a.price ?? 0) > 0) s += 20;
  if ((a.userRatingCount ?? 0) > 500) s += 10;
  s += Math.min(9, Math.log10((a.userRatingCount ?? 0) + 1));
  return s;
}
const seedByTrack = new Map(SEEDS.map((s) => [s.trackId, s]));
const seedBySteam = new Map(SEEDS.map((s) => [s.steamAppId, s]));

function makeGame(app, steam, review) {
  const genres = (steam.genres ?? []).map((g) => GENRE_ZH[g.description]).filter(Boolean);
  const primary = genres.find((g) => !["独立", "抢先体验", "免费"].includes(g)) ?? genres[0] ?? null;
  const blob = `${(steam.developers ?? []).join(" ")} ${(steam.publishers ?? []).join(" ")}`;
  const platforms = ["Steam"];
  for (const [re, label] of PUBLISHER_BADGES) if (re.test(blob) && !platforms.includes(label)) platforms.push(label);
  return {
    trackId: app.trackId,
    name: app.trackName,
    nameUs: app.trackName,
    iconUrl: iconUrlOf(app),
    steamAppId: steam.steam_appid,
    steamName: steam.name,
    developer: steam.developers?.[0] ?? null,
    publisher: steam.publishers?.[0] ?? null,
    genres,
    genre: primary,
    platforms,
    steamReviewLabel: review ? (REVIEW_ZH[review.desc] ?? review.desc) : null,
    steamReviewDesc: review?.desc ?? null,
    steamPositivePct: review?.pct ?? null,
    steamReviewCount: review?.count ?? null,
    steamPriceUs: steam.price_overview?.final_formatted ?? null,
    steamReleaseDate: toIsoDate(steam.release_date?.date ?? ""),
    iosReleaseDate: String(app.releaseDate ?? "").slice(0, 10) || null,
    alternatives: [],
    netflix: /netflix/i.test(`${app.sellerName ?? ""} ${app.artistName ?? ""} ${app.trackName ?? ""}`),
  };
}

async function build() {
  const { apps: pool0 } = loadJson(APPS_FILE, { apps: [] });
  if (!pool0.length) throw new Error("no harvested apps; run --stage=harvest first");
  // App Store games only (plus hand-verified seeds even if categorised elsewhere)
  const allGames = pool0.filter((a) => a.primaryGenreName === "Games" || seedByTrack.has(a.trackId));
  // Pre-filter to plausible PC ports: paid titles, Netflix games, or apps from the PC publishers we enumerate.
  const skipTok = new Set(["inc", "ltd", "llc", "corporation", "corp", "co", "games", "software", "interactive", "entertainment", "studios", "studio", "media", "digital", "the"]);
  const artistWants = [...new Set(ARTISTS)].map((n) => cleanText(n).split(" ").filter((t) => t && !skipTok.has(t))).filter((w) => w.length);
  const isPcArtist = (an) => {
    const at = new Set(cleanText(an).split(" "));
    return artistWants.some((w) => w.every((t) => at.has(t)));
  };
  const apps = allGames.filter((a) => isIosApp(a)).filter((a) =>
    seedByTrack.has(a.trackId) || (a.price ?? 0) > 0 || /netflix/i.test(`${a.sellerName ?? ""} ${a.artistName ?? ""} ${a.trackName ?? ""}`) || isPcArtist(a.artistName ?? ""),
  );
  console.log("[build] iOS apps in pool:", pool0.length, "→ games:", allGames.length, "→ PC-plausible:", apps.length);

  // group duplicate store listings (original / NETFLIX / deluxe …) by cleaned title
  const groups = new Map();
  for (const a of apps) {
    const k = cleanText(a.trackName);
    if (!k) continue;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(a);
  }
  let reps = [...groups.values()].map((arr) => arr.slice().sort((x, y) => rankApp(y) - rankApp(x))[0]);
  if (ONLY) reps = reps.filter((a) => ONLY.some((t) => cleanText(a.trackName).includes(t)));
  console.log("[build] unique title groups:", reps.length, ONLY ? `(filtered to ${ONLY.join(",")})` : "");

  // ---- Phase A: CheapShark title lookups (cheap, parallel) ----
  const pending = [];
  const rejects = [];
  let matched = 0;
  await pool(reps, 5, 20, async (app) => {
    const seed = seedByTrack.get(app.trackId);
    if (seed) { pending.push({ app, cands: [{ appid: seed.steamAppId, sim: 1, seed: true }] }); return; }
    if (!app.artworkUrl100) return;
    let results = await cheapSharkGames(app.trackName);
    if (results === null) { rejects.push([app.trackName, "cheapshark-error"]); return; }
    if (!results.length) {
      const short = app.trackName.split(/\s*[:\-–—]\s*/)[0].trim();
      if (short && cleanText(short) !== cleanText(app.trackName)) {
        results = await cheapSharkGames(short);
        if (results === null) { rejects.push([app.trackName, "cheapshark-error"]); return; }
      }
    }
    if (!results.length) { rejects.push([app.trackName, "no-cheapshark-hit"]); return; }
    const scored = results
      .map((r) => ({ ...r, sim: nameSim(app.trackName, r.title) }))
      .filter((r) => r.sim >= 0.78)
      .sort((a, b) => b.sim - a.sim || a.appid - b.appid);
    if (!scored.length) { rejects.push([app.trackName, "no-title-match: " + results.slice(0, 3).map((r) => r.title).join(" / ")]); return; }
    pending.push({ app, cands: scored.slice(0, 4).map((c) => ({ appid: c.appid, sim: c.sim })) });
    if (++matched % 400 === 0) console.log("[build] title-matched", matched, "pending", pending.length);
  });
  console.log("[build] title-matched candidates:", pending.length, "rejected upfront:", rejects.length);

  // ---- Phase B: Steam appdetails for all candidate AppIDs ----
  const ids = [...new Set(pending.flatMap((p) => p.cands.map((c) => c.appid)))];
  console.log("[build] unique steam ids to verify:", ids.length);
  await steamDetails(ids);

  // ---- Phase C: verify name + PC-first direction ----
  const accepted = [];
  for (const p of pending) {
    let chosen = null;
    let lastWhy = "";
    for (const c of p.cands) {
      if (c.seed) { chosen = { app: p.app, appid: c.appid, sim: 1, seed: true }; break; }
      const steam = steamCache[c.appid];
      if (!steam) { lastWhy = "no-steam-data"; continue; }
      if (JUNK_STEAM.test(steam.name)) { lastWhy = `junk: ${steam.name}`; continue; }
      const sim2 = nameSim(p.app.trackName, steam.name);
      if (sim2 < 0.8) { lastWhy = `name mismatch: ${steam.name}`; continue; }
      const dir = pickPcFirst(steam, p.app.releaseDate);
      if (!dir.ok) { lastWhy = `${steam.name}: ${dir.why}`; continue; }
      chosen = { app: p.app, appid: c.appid, sim: sim2, seed: false };
      break;
    }
    if (chosen) accepted.push(chosen); else rejects.push([p.app.trackName, lastWhy || "no-verified-steam"]);
  }
  console.log("[build] verified PC-first matches:", accepted.length);

  // ---- dedupe by Steam AppID (keep best iOS listing) ----
  const bySteam = new Map();
  for (const c of accepted) {
    const prev = bySteam.get(c.appid);
    if (!prev) { bySteam.set(c.appid, c); continue; }
    const better = c.seed && !prev.seed ? c
      : prev.seed && !c.seed ? prev
      : rankApp(c.app) > rankApp(prev.app) ? c : prev;
    bySteam.set(c.appid, better);
  }
  const chosenList = [...bySteam.values()];
  console.log("[build] unique Steam games:", chosenList.length);

  // ---- reviews (parallel) ----
  let ri = 0;
  await pool(chosenList, 4, 0, async (c) => {
    await cheapReviews(c.appid);
    if (++ri % 100 === 0) console.log("[build] reviews", ri, "/", chosenList.length);
  });

  const games = [];
  for (const c of chosenList) {
    const steam = steamCache[c.appid];
    if (!steam) continue;
    games.push(makeGame(c.app, steam, reviewCache[c.appid] ?? null));
  }
  games.sort((a, b) => (b.steamReviewCount ?? -1) - (a.steamReviewCount ?? -1) || a.name.localeCompare(b.name));

  // ---- 保护：上游限流 / 网络故障会让这一轮少很多匹配，绝不拿残缺结果覆盖线上清单 ----
  let prev = null;
  try { prev = JSON.parse(fs.readFileSync(OUT, "utf8")); } catch { /* first run */ }
  const prevGames = Array.isArray(prev?.games) ? prev.games : [];
  if (prevGames.length >= 30 && games.length < Math.floor(prevGames.length * 0.85)) {
    console.error(`[build] 本轮只得到 ${games.length} 款（现有 ${prevGames.length} 款），疑似上游数据不全；保留现有快照，不覆盖`);
    process.exitCode = 2;
    return;
  }
  const prevSteamIds = new Set(prevGames.map((g) => g.steamAppId));
  const added = games.filter((g) => !prevSteamIds.has(g.steamAppId));
  const removed = prevGames.filter((g) => !games.some((x) => x.steamAppId === g.steamAppId));
  console.log(`[build] NEW games (+${added.length}):`, added.slice(0, 40).map((g) => g.name).join(" / ") || "(none)");
  if (removed.length) console.log(`[build] removed (-${removed.length}):`, removed.slice(0, 20).map((g) => g.name).join(" / "));

  const snapshot = {
    at: Date.now(),
    generatedAt: new Date().toISOString(),
    source: "名录：App Store 开发者全量枚举 + 标题检索 + 每日游戏榜，逐条与 Steam 交叉核验（PC 版早于 iOS 版）；评价/价格：Steam appdetails + CheapShark + Apple iTunes Lookup",
    games,
  };
  fs.writeFileSync(OUT, JSON.stringify(snapshot, null, 2));
  fs.writeFileSync(path.join(CACHE_DIR, "report.txt"), [
    "ACCEPTED " + games.length,
    ...games.map((g) => `${g.steamAppId}\t${g.trackId}\t${g.name}\t|\t${g.steamName}\t|\t${g.steamReviewLabel ?? "-"} ${g.steamPositivePct ?? ""} ${g.steamReviewCount ?? ""}\t|\tPC ${g.steamReleaseDate ?? "?"} / iOS ${g.iosReleaseDate ?? "?"}\t|\t${g.developer ?? "?"} / ${g.publisher ?? "?"}\t|\t${g.platforms.join(",")}`),
    "",
    "REJECTED " + rejects.length,
    ...rejects.map(([n, w]) => `${n}\t←\t${w}`),
  ].join("\n"));
  console.log("[build] wrote", games.length, "games →", OUT);
  const noReview = games.filter((g) => !g.steamReviewLabel);
  console.log("[build] without Steam review:", noReview.length, noReview.slice(0, 20).map((g) => g.name).join(", "));
  const byPlat = {};
  for (const g of games) for (const p of g.platforms) byPlat[p] = (byPlat[p] ?? 0) + 1;
  console.log("[build] platforms:", JSON.stringify(byPlat));
  console.log("[build] top10:", games.slice(0, 10).map((g) => `${g.name}(${g.steamPositivePct}%/${g.steamReviewCount})`).join(", "));
}

// =====================================================================
// main
// =====================================================================
if (STAGE === "harvest") await harvest();
else if (STAGE === "build") await build();
else { await harvest(); await build(); }
