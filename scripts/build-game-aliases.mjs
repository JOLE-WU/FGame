#!/usr/bin/env node
/**
 * 生成 data/game-name-aliases.json —— 游戏库「中英文名自动匹配」用的别名表。
 *
 * 两个来源合并：
 *  1) Steam 官方简体中文名：用 IStoreBrowseService/GetItems 批量取（一次 60 个
 *     appid），只保留确实带汉字的条目。大面积覆盖有官方中文名的游戏
 *     （巫师3、地铁2033、暗黑地牢…）。
 *  2) 常见游戏的通行中文译名（HOT_ZH）：Steam 没有官方中文名的那些知名
 *     游戏，玩家搜的往往是民间译名（Hades → 哈迪斯、Celeste → 蔚蓝）。
 *
 * 输出结构：
 *   {
 *     generatedAt,
 *     byAppid: { "504230": ["Celeste 蔚蓝"] },   // Steam appid → 官方中文名
 *     byTitle: { "hades": ["哈迪斯", "黑帝斯"] } // 归一化英文标题 → 别名
 *   }
 *
 * 重新跑：node scripts/build-game-aliases.mjs
 */
import Database from "better-sqlite3";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const DB_PATH = process.env.FGAME_DB ?? join(ROOT, "fgame.db");
const OUT = join(ROOT, "data", "game-name-aliases.json");

function normName(s) {
  return s
    .toLowerCase()
    .replace(/[《》"“”'‘’™®©:：·・\-–—]/g, " ")
    .replace(/[^a-z0-9\u4e00-\u9fff ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}
function baseTitle(title) {
  let t = title
    .replace(/\s*\([^)]*\)\s*/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  for (let i = 0; i < 3; i++) {
    const next = t.replace(/\s+(giveaways?|steam key|key|beta|playtest)$/i, "").trim();
    if (next === t || next.length < 2) break;
    t = next;
  }
  return t;
}
const keyOf = (t) => normName(baseTitle(t));

/**
 * 通行中文译名（Steam 没有官方中文名、但国内玩家普遍用中文称呼的游戏）。
 * 只收译名确定的；同一条目可写多个常见叫法（都参与搜索匹配）。
 */
const HOT_ZH = {
  "20 Minutes Till Dawn": ["黎明前20分钟"],
  "7 Days to Die": ["七日杀"],
  "A Mortician's Tale": ["殡葬师的故事"],
  "A Plague Tale: Innocence": ["瘟疫传说 无罪"],
  "A Plague Tale: Requiem": ["瘟疫传说 安魂曲"],
  "A Short Hike": ["短途旅行"],
  "A Way Out": ["逃出生天"],
  "Ace Attorney": ["逆转裁判"],
  "Across the Obelisk": ["方尖碑彼端"],
  "Aer Memories of Old": ["旧忆"],
  "Against the Storm": ["风暴之城"],
  "Age of Empires II": ["帝国时代2"],
  "Age of Empires IV": ["帝国时代4"],
  "AI: The Somnium Files": ["AI 梦境档案"],
  "American Truck Simulator": ["美国卡车模拟"],
  "Among Us": ["太空狼人杀", "在我们之中"],
  "Angry Birds": ["愤怒的小鸟"],
  "Animal Crossing": ["动物森友会"],
  "Anno": ["纪元"],
  "Antichamber": ["反空间"],
  "Apex Legends": ["Apex英雄"],
  "ARK: Survival Ascended": ["方舟 生存飞升"],
  "Ark: Survival Evolved": ["方舟 生存进化", "方舟生存进化"],
  "Arknights": ["明日方舟"],
  "Assassin's Creed": ["刺客信条"],
  "Astroneer": ["异星探险家"],
  "Axiom Verge": ["公理边缘"],
  "Azur Lane": ["碧蓝航线"],
  "Baba Is You": ["巴巴是你"],
  "Backpack Battles": ["背包乱斗"],
  "Backpack Hero": ["背包英雄"],
  "Balatro": ["小丑牌"],
  "Baldur's Gate 3": ["博德之门3", "博德之门"],
  "Bastion": ["堡垒"],
  "Batman: Arkham City": ["蝙蝠侠 阿卡姆之城"],
  "Batman: Arkham Knight": ["蝙蝠侠 阿卡姆骑士"],
  "Batman: The Telltale Series": ["蝙蝠侠"],
  "BattleBlock Theater": ["战斗砖块剧场"],
  "Battlefleet Gothic: Armada": ["哥特舰队 阿玛达"],
  "Bayonetta": ["猎天使魔女"],
  "Beat Saber": ["节奏光剑"],
  "Beholder": ["旁观者"],
  "Bellwright": ["钟声之主"],
  "Besiege": ["围攻"],
  "BioShock": ["生化奇兵"],
  "BioShock Infinite": ["生化奇兵 无限"],
  "Black Myth: Wukong": ["黑神话 悟空", "黑神话悟空"],
  "Blasphemous": ["渎神"],
  "Blasphemous 2": ["渎神2"],
  "Bloodborne": ["血源诅咒"],
  "Bloons TD": ["气球塔防"],
  "Bloons TD 6": ["气球塔防6"],
  "Blue Archive": ["蔚蓝档案"],
  "Borderlands": ["无主之地"],
  "Borderlands 2": ["无主之地2"],
  "Borderlands 3": ["无主之地3"],
  "Braid": ["时空幻境"],
  "Brotato": ["土豆兄弟"],
  "Brothers: A Tale of Two Sons": ["兄弟 双子传说"],
  "Buckshot Roulette": ["恶魔轮盘"],
  "Bully": ["恶霸鲁尼"],
  "Castle Crashers": ["城堡破坏者"],
  "Castlevania": ["恶魔城"],
  "Celeste": ["蔚蓝"],
  "Chained Together": ["链在一起"],
  "Chinese Paladin": ["仙剑奇侠传"],
  "Chrono Trigger": ["时空之轮"],
  "Cities: Skylines": ["都市天际线"],
  "Cities: Skylines II": ["都市天际线2"],
  "Civilization VI": ["文明6", "文明VI"],
  "Civilization VII": ["文明7"],
  "Clannad": ["CLANNAD"],
  "Clash of Clans": ["部落冲突"],
  "Clash Royale": ["皇室战争"],
  "Coffee Talk": ["咖啡心语"],
  "Company of Heroes": ["英雄连"],
  "Content Warning": ["内容警告"],
  "Contra": ["魂斗罗"],
  "Cookie Run": ["姜饼人"],
  "Core Keeper": ["护核纪元"],
  "Counter-Strike 2": ["反恐精英2", "CS2"],
  "Counter-Strike: Global Offensive": ["反恐精英 全球攻势", "CSGO"],
  "Crash Bandicoot": ["古惑狼"],
  "Crash Team Racing": ["古惑狼赛车"],
  "Crusader Kings": ["十字军之王"],
  "Cube Escape": ["方块逃脱"],
  "Cult of the Lamb": ["咩咩启示录"],
  "Cuphead": ["茶杯头"],
  "Cut the Rope": ["割绳子"],
  "Cyberpunk 2077": ["赛博朋克2077", "赛博朋克"],
  "Danganronpa": ["弹丸论破"],
  "Danganronpa: Trigger Happy Havoc": ["弹丸论破 希望的学园和绝望的高中生"],
  "Dark Souls II": ["黑暗之魂2"],
  "Dark Souls III": ["黑暗之魂3", "黑魂3"],
  "Dark Souls: Remastered": ["黑暗之魂 重制版", "黑暗之魂"],
  "Dave the Diver": ["潜水员戴夫"],
  "Days Gone": ["往日不再"],
  "Dead by Daylight": ["黎明杀机"],
  "Dead Cells": ["死亡细胞"],
  "Dead Island": ["死亡岛"],
  "Death Must Die": ["死神必须死"],
  "Death Stranding": ["死亡搁浅"],
  "Death's Door": ["死亡之门"],
  "Deep Rock Galactic": ["深岩银河"],
  "Deep Rock Galactic: Survivor": ["深岩银河 幸存者"],
  "Deltarune": ["三角符文"],
  "Detroit: Become Human": ["底特律 化身为人"],
  "Deus Ex": ["杀出重围"],
  "Devil May Cry": ["鬼泣"],
  "Devil May Cry 5": ["鬼泣5"],
  "Diablo": ["暗黑破坏神"],
  "Diablo IV": ["暗黑破坏神4", "暗黑4"],
  "Dinkum": ["澳洲梦想镇"],
  "Disco Elysium": ["极乐迪斯科"],
  "Dishonored": ["耻辱"],
  "Dishonored 2": ["耻辱2"],
  "Divinity: Original Sin 2": ["神界 原罪2", "神界原罪2"],
  "Doki Doki Literature Club": ["心跳文学部"],
  "Don't Starve": ["饥荒"],
  "Don't Starve Together": ["饥荒联机版"],
  "DOOM": ["毁灭战士"],
  "DOOM Eternal": ["毁灭战士 永恒"],
  "Dorfromantik": ["筑梦颂"],
  "Dota 2": ["刀塔2", "DOTA2"],
  "Dragon Ball": ["龙珠"],
  "Dragon's Dogma": ["龙之信条"],
  "Dredge": ["渔帆暗涌"],
  "Duck Game": ["鸭王争霸赛"],
  "Dying Light": ["消逝的光芒"],
  "Dying Light 2": ["消逝的光芒2"],
  "Elden Ring": ["艾尔登法环", "老头环"],
  "Elite Dangerous": ["精英 危险"],
  "Ender Lilies": ["终焉之莉莉"],
  "Ender Magnolia": ["终焉之玛格诺利亚"],
  "Endless Space": ["无尽空间"],
  "Enshrouded": ["雾锁王国"],
  "Enter the Gungeon": ["挺进地牢"],
  "Escape Academy": ["逃脱学院"],
  "Escape Simulator": ["逃脱模拟器"],
  "Euro Truck Simulator 2": ["欧洲卡车模拟2", "欧卡2"],
  "Europa Universalis": ["欧陆风云"],
  "EVE Online": ["星战前夜"],
  "Everspace": ["永久空间"],
  "Everspace 2": ["永久空间2"],
  "F.I.S.T.: Forged In Shadow Torch": ["暗影火炬城"],
  "Factorio": ["异星工厂"],
  "Fall Guys": ["糖豆人"],
  "Fallout": ["辐射"],
  "Fallout 4": ["辐射4"],
  "Fallout 76": ["辐射76"],
  "Fallout: New Vegas": ["辐射 新维加斯"],
  "Far Cry": ["孤岛惊魂"],
  "Farming Simulator": ["模拟农场"],
  "Final Fantasy": ["最终幻想"],
  "Final Fantasy VII Remake": ["最终幻想7 重制版", "最终幻想7"],
  "Final Fantasy XV": ["最终幻想15"],
  "Final Fantasy XVI": ["最终幻想16"],
  "Fire Emblem": ["火焰之纹章"],
  "Firewatch": ["看火人"],
  "Five Nights at Freddy's": ["玩具熊的五夜后宫", "玩具熊的五夜惊魂"],
  "Five Nights at Freddy's 2": ["玩具熊的五夜后宫2"],
  "Five Nights at Freddy's 4": ["玩具熊的五夜后宫4"],
  "Florence": ["弗洛伦斯"],
  "Flotsam": ["浮木"],
  "For Honor": ["荣耀战魂"],
  "Forza": ["极限竞速"],
  "Frostpunk": ["冰汽时代", "冰霜朋克"],
  "Frostpunk 2": ["冰汽时代2"],
  "Fruit Ninja": ["水果忍者"],
  "FTL": ["超越光速"],
  "FTL: Faster Than Light": ["超越光速"],
  "Garry's Mod": ["盖瑞模组"],
  "Gears of War": ["战争机器"],
  "Genshin Impact": ["原神"],
  "Getting Over It": ["掘地求升"],
  "Ghost of Tsushima": ["对马岛之魂"],
  "Ghost of Tsushima Director's Cut": ["对马岛之魂 导演剪辑版"],
  "Ghost Recon": ["幽灵行动"],
  "Ghostwire: Tokyo": ["幽灵线 东京"],
  "Goat Simulator": ["模拟山羊"],
  "Goat Simulator 3": ["模拟山羊3"],
  "God of War": ["战神"],
  "God of War Ragnarök": ["战神 诸神黄昏"],
  "Gorogoa": ["画中世界"],
  "Grand Theft Auto IV": ["侠盗猎车手4", "GTA4"],
  "Grand Theft Auto V": ["侠盗猎车手5", "GTA5", "GTA V"],
  "Grand Theft Auto: San Andreas": ["侠盗猎车手 圣安地列斯", "GTA 圣安地列斯"],
  "Graveyard Keeper": ["守墓人", "墓场物语"],
  "Green Hell": ["绿色地狱"],
  "Griftlands": ["欺诈之地"],
  "Gris": ["格莉丝"],
  "Grounded": ["禁闭求生"],
  "Guacamelee!": ["墨西哥英雄大混战"],
  "Gujian": ["古剑奇谭"],
  "Gujian 3": ["古剑奇谭3"],
  "Hades": ["哈迪斯", "黑帝斯"],
  "Hades II": ["哈迪斯2", "哈迪斯II"],
  "Half-Life": ["半条命"],
  "Half-Life 2": ["半条命2"],
  "Half-Life: Alyx": ["半条命 爱莉克斯"],
  "Halls of Torment": ["折磨大厅"],
  "Halo: The Master Chief Collection": ["光环 士官长合集", "光环"],
  "Harvest Moon": ["牧场物语"],
  "Hearthstone": ["炉石传说"],
  "Hearts of Iron": ["钢铁雄心"],
  "Heavy Rain": ["暴雨"],
  "Hero's Adventure: Road to Passion": ["大侠立志传"],
  "Hi-Fi Rush": ["完美音浪"],
  "Hidden Folks": ["隐藏的人"],
  "Higurashi": ["寒蝉鸣泣之时"],
  "Hitman": ["杀手"],
  "Hollow Knight": ["空洞骑士"],
  "Hollow Knight: Silksong": ["空洞骑士 丝之歌", "丝之歌"],
  "Homeworld": ["家园"],
  "Honkai: Star Rail": ["崩坏 星穹铁道", "星穹铁道"],
  "Horizon Zero Dawn": ["地平线 零之曙光"],
  "Hotline Miami": ["迈阿密热线"],
  "House Flipper": ["房产达人"],
  "House Flipper 2": ["房产达人2"],
  "Human: Fall Flat": ["人类一败涂地"],
  "Icey": ["艾希"],
  "Inscryption": ["邪恶冥刻"],
  "INSIDE": ["深入"],
  "Into the Breach": ["陷阵之志"],
  "It Takes Two": ["双人成行"],
  "Jackbox Party Pack": ["你画我猜"],
  "Jetpack Joyride": ["疯狂喷气机"],
  "Journey": ["风之旅人"],
  "Journey to the Savage Planet": ["野蛮星球之旅"],
  "Just Cause": ["正当防卫"],
  "Just Dance": ["舞力全开"],
  "Katana ZERO": ["武士零"],
  "Keep Talking and Nobody Explodes": ["继续说话就有人爆炸"],
  "Kentucky Route Zero": ["肯塔基零号公路"],
  "Kerbal Space Program": ["坎巴拉太空计划"],
  "Kingdom Come: Deliverance": ["天国 拯救"],
  "Kingdom Rush": ["王国保卫战"],
  "Kingdom Rush 5: Alliance": ["王国保卫战5 联盟"],
  "Kingdom Rush Frontiers": ["王国保卫战 前线"],
  "Kingdom Rush Origins": ["王国保卫战 起源"],
  "Kingdom Rush Vengeance": ["王国保卫战 复仇"],
  "L.A. Noire": ["黑色洛城"],
  "League of Legends": ["英雄联盟", "LOL"],
  "Left 4 Dead": ["求生之路"],
  "Left 4 Dead 2": ["求生之路2"],
  "Lethal Company": ["致命公司"],
  "Lies of P": ["匹诺曹的谎言"],
  "Life is Strange": ["奇异人生"],
  "Like a Dragon": ["如龙"],
  "LIMBO": ["地狱边境"],
  "Little Busters": ["小小克星"],
  "Little Nightmares": ["小小噩梦"],
  "LittleBigPlanet": ["小小大星球"],
  "Loop Hero": ["循环英雄"],
  "Mad Max": ["疯狂的麦克斯"],
  "Mafia": ["四海兄弟", "黑手党"],
  "Mafia II": ["四海兄弟2"],
  "Mafia III": ["四海兄弟3"],
  "Magicka": ["魔能"],
  "Manifold Garden": ["多重花园"],
  "Manor Lords": ["庄园领主"],
  "Marvel's Spider-Man Remastered": ["漫威蜘蛛侠"],
  "Marvel's Spider-Man: Miles Morales": ["蜘蛛侠 迈尔斯"],
  "Max Payne": ["马克思佩恩"],
  "Medieval Dynasty": ["中世纪王朝"],
  "Metal Gear Solid": ["潜龙谍影", "合金装备"],
  "Metal Slug": ["合金弹头"],
  "Metro 2033": ["地铁2033"],
  "Metro Exodus": ["地铁 离去"],
  "Metro: Last Light": ["地铁 最后的曙光"],
  "Microsoft Flight Simulator": ["微软飞行模拟"],
  "Middle-earth: Shadow of Mordor": ["中土世界 暗影魔多"],
  "Middle-earth: Shadow of War": ["中土世界 战争之影"],
  "Minecraft": ["我的世界"],
  "Minecraft Dungeons": ["我的世界 地下城"],
  "Mini Metro": ["迷你地铁"],
  "Mini Motorways": ["迷你公路"],
  "MiSide": ["米塔"],
  "Monster Hunter Rise": ["怪物猎人 崛起"],
  "Monster Hunter Wilds": ["怪物猎人 荒野"],
  "Monster Hunter: World": ["怪物猎人 世界", "怪猎世界"],
  "Monster Train": ["怪物火车"],
  "Monument Valley": ["纪念碑谷"],
  "Monument Valley 2": ["纪念碑谷2"],
  "Mortal Kombat": ["真人快打"],
  "Mount & Blade": ["骑马与砍杀"],
  "Mount & Blade II: Bannerlord": ["骑马与砍杀2", "骑砍2"],
  "Moving Out": ["胡闹搬家"],
  "My Time at Portia": ["波西亚时光"],
  "My Time at Sandrock": ["沙石镇时光"],
  "Necesse": ["奈斯启示录"],
  "Need for Speed": ["极品飞车"],
  "Needy Streamer Overload": ["主播女孩重度依赖"],
  "Neon Abyss": ["霓虹深渊"],
  "NieR Replicant": ["尼尔 人工生命"],
  "NieR:Automata": ["尼尔 机械纪元", "尼尔"],
  "Night in the Woods": ["林中之夜"],
  "Nine Sols": ["九日"],
  "No Man's Sky": ["无人深空"],
  "Not Tonight": ["今夜不回家"],
  "Octopath Traveler": ["八方旅人"],
  "Only Up!": ["只有向上"],
  "Ori and the Blind Forest": ["奥日与黑暗森林", "奥日"],
  "Ori and the Will of the Wisps": ["奥日与萤火意志"],
  "Orwell": ["奥威尔"],
  "Outer Wilds": ["星际拓荒"],
  "Overcooked": ["胡闹厨房", "煮糊了"],
  "Overcooked! 2": ["胡闹厨房2", "煮糊了2"],
  "Overcooked! All You Can Eat": ["胡闹厨房 全都好吃"],
  "Overwatch": ["守望先锋"],
  "Oxenfree": ["狼奔豕突"],
  "Oxenfree II": ["狼奔豕突2"],
  "Palworld": ["幻兽帕鲁"],
  "Papers, Please": ["请出示文件"],
  "Party Animals": ["猛兽派对"],
  "Payday": ["收获日"],
  "PC Building Simulator": ["装机模拟器"],
  "Peak": ["顶峰"],
  "Peglin": ["哥布林弹球"],
  "Persona 3 Reload": ["女神异闻录3"],
  "Persona 4 Golden": ["女神异闻录4", "P4G"],
  "Persona 5 Royal": ["女神异闻录5", "P5R", "女神异闻录5 皇家版"],
  "Phantom Blade Zero": ["影之刃零"],
  "Phasmophobia": ["恐鬼症"],
  "Planet Coaster": ["过山车之星"],
  "Planet Zoo": ["动物园之星"],
  "Planetarian": ["星之梦"],
  "Plants vs. Zombies": ["植物大战僵尸"],
  "Pokemon": ["宝可梦"],
  "Portal": ["传送门"],
  "Portal 2": ["传送门2"],
  "Portal Stories: Mel": ["传送门故事 梅尔"],
  "PowerWash Simulator": ["冲就完事模拟器"],
  "Prince of Persia": ["波斯王子"],
  "Prison Architect": ["监狱建筑师"],
  "Project Zomboid": ["僵尸毁灭工程"],
  "PUBG: BATTLEGROUNDS": ["绝地求生", "吃鸡"],
  "Pummel Party": ["揍击派对"],
  "Pyre": ["柴堆"],
  "Raft": ["木筏求生"],
  "Rainbow Six": ["彩虹六号"],
  "Ratchet & Clank": ["瑞奇与叮当"],
  "Rayman": ["雷曼"],
  "Rayman Legends": ["雷曼传奇"],
  "Rayman Origins": ["雷曼起源"],
  "Rebel Galaxy": ["勇闯银河系"],
  "Rebel Galaxy Outlaw": ["勇闯银河系 亡命徒"],
  "Red Dead Redemption": ["荒野大镖客"],
  "Red Dead Redemption 2": ["荒野大镖客2", "荒野大镖客 救赎2"],
  "Resident Evil 2": ["生化危机2"],
  "Resident Evil 4": ["生化危机4"],
  "Resident Evil Village": ["生化危机8", "生化危机 村庄"],
  "Return of the Obra Dinn": ["奥伯拉丁的回归"],
  "RimWorld": ["环世界"],
  "Rise of the Tomb Raider": ["古墓丽影 崛起"],
  "Risk of Rain": ["雨中冒险"],
  "Risk of Rain 2": ["雨中冒险2"],
  "Rocket League": ["火箭联盟"],
  "Roguebook": ["盗贼之书"],
  "Rust": ["腐蚀"],
  "Rusty Lake": ["绣湖"],
  "RV There Yet": ["房车到了吗"],
  "Sable": ["沙贝"],
  "Sackboy: A Big Adventure": ["麻布仔大冒险"],
  "Saints Row": ["黑道圣徒"],
  "Salt and Sacrifice": ["盐与牺牲"],
  "Salt and Sanctuary": ["盐与避难所"],
  "Samurai Shodown": ["侍魂"],
  "Satisfactory": ["幸福工厂"],
  "Scrap Mechanic": ["废品机械师"],
  "Sea of Solitude": ["孤独之海"],
  "Sea of Thieves": ["盗贼之海"],
  "Sekiro: Shadows Die Twice": ["只狼", "只狼 影逝二度"],
  "Sengoku Dynasty": ["战国王朝"],
  "Shadow of the Tomb Raider": ["古墓丽影 暗影"],
  "Shovel Knight": ["铲子骑士"],
  "Silent Hill": ["寂静岭"],
  "SimCity": ["模拟城市"],
  "Sins of a Solar Empire": ["太阳帝国的原罪"],
  "Skul: The Hero Slayer": ["骷髅 英雄杀手"],
  "Slay the Spire": ["杀戮尖塔"],
  "Slay the Spire 2": ["杀戮尖塔2"],
  "Sleeping Dogs": ["热血无赖"],
  "Slime Rancher": ["史莱姆牧场"],
  "Slime Rancher 2": ["史莱姆牧场2"],
  "Sonic": ["索尼克"],
  "Sons of the Forest": ["森林之子"],
  "Sons Of The Forest": ["森林之子"],
  "Soulstone Survivors": ["灵魂石幸存者"],
  "Splatoon": ["斯普拉遁"],
  "Split Fiction": ["双影奇境"],
  "Spyro Reignited Trilogy": ["小龙斯派罗 重燃三部曲"],
  "Star Citizen": ["星际公民"],
  "Star Wars Battlefront II": ["星球大战 前线2"],
  "Star Wars Jedi: Fallen Order": ["星球大战 绝地 陨落的武士团"],
  "Star Wars: Squadrons": ["星球大战 战机中队"],
  "Starbound": ["星界边境"],
  "StarCraft": ["星际争霸"],
  "Stardew Valley": ["星露谷物语", "星露谷"],
  "Starpoint Gemini": ["双子星座"],
  "Starsector": ["远行星号"],
  "State of Decay": ["腐烂国度"],
  "SteamWorld Dig": ["蒸汽世界 挖掘"],
  "SteamWorld Dig 2": ["蒸汽世界 挖掘2"],
  "SteamWorld Heist": ["蒸汽世界 劫掠"],
  "Steins;Gate": ["命运石之门"],
  "Stellar Blade": ["剑星"],
  "Stellaris": ["群星"],
  "Stick Fight": ["火柴人大战"],
  "Story of Seasons": ["牧场物语"],
  "Street Fighter": ["街头霸王", "街霸"],
  "Subnautica": ["深海迷航"],
  "Subnautica: Below Zero": ["深海迷航 冰点之下"],
  "Subway Surfers": ["地铁跑酷"],
  "Suikoden": ["幻想水浒传"],
  "Summer Pockets": ["夏日口袋"],
  "Super Mario": ["超级马力欧", "超级马里奥"],
  "Superhot": ["燥热"],
  "Superliminal": ["超阈限空间"],
  "Surgeon Simulator": ["外科模拟"],
  "Sword and Fairy": ["仙剑奇侠传"],
  "Sword and Fairy 7": ["仙剑奇侠传7"],
  "Sword of the Necromancer": ["死灵法师之剑"],
  "Tales from the Borderlands": ["无主之地传说"],
  "Team Fortress 2": ["军团要塞2"],
  "Tekken": ["铁拳"],
  "Terraria": ["泰拉瑞亚"],
  "The Beginner's Guide": ["新手指南"],
  "The Binding of Isaac": ["以撒的结合"],
  "The Binding of Isaac: Rebirth": ["以撒的结合", "以撒的结合 重生"],
  "The Crew": ["飙酷车神"],
  "The Division": ["全境封锁"],
  "The Elder Scrolls IV: Oblivion": ["上古卷轴4", "湮灭"],
  "The Elder Scrolls V: Skyrim": ["上古卷轴5", "上古卷轴 天际", "老滚5"],
  "The Escapists": ["逃脱者"],
  "The Evil Within": ["恶灵附身"],
  "The Forest": ["森林"],
  "The House in Fata Morgana": ["海市蜃楼之馆"],
  "The King of Fighters": ["拳皇"],
  "The Last of Us Part I": ["最后生还者", "美国末日"],
  "The Last of Us Part II": ["最后生还者2"],
  "The Legend of Sword and Fairy": ["仙剑奇侠传"],
  "The Legend of Zelda": ["塞尔达传说"],
  "The Long Dark": ["漫漫长夜"],
  "The Outer Worlds": ["天外世界"],
  "The Past Within": ["内在昔日"],
  "The Room": ["未上锁的房间"],
  "The Sims": ["模拟人生"],
  "The Sims 4": ["模拟人生4"],
  "The Stanley Parable": ["史丹利的寓言"],
  "The Talos Principle": ["塔罗斯的法则"],
  "The Unfinished Swan": ["未完成的天鹅"],
  "The Walking Dead": ["行尸走肉"],
  "The Wandering Village": ["漂泊牧歌"],
  "The Witcher": ["巫师"],
  "The Witcher 2: Assassins of Kings": ["巫师2"],
  "The Witcher 3: Wild Hunt": ["巫师3", "巫师3 狂猎"],
  "The Witness": ["见证者"],
  "The Wolf Among Us": ["与狼同行"],
  "This War of Mine": ["这是我的战争"],
  "Tiny Rogues": ["小小盗贼"],
  "Tiny Tina's Wonderlands": ["小缇娜的奇幻之地"],
  "Titanfall": ["泰坦陨落"],
  "Tomb Raider": ["古墓丽影"],
  "Total War": ["全面战争"],
  "Total War: WARHAMMER": ["全面战争 战锤"],
  "Tower of Fantasy": ["幻塔"],
  "Townscaper": ["城镇叠叠乐"],
  "Transistor": ["晶体管"],
  "Trine": ["三位一体"],
  "Trine 2": ["三位一体2"],
  "Trine 3": ["三位一体3"],
  "Trine 4": ["三位一体4"],
  "Tropico": ["海岛大亨"],
  "Tropico 6": ["海岛大亨6"],
  "Tunic": ["图尼克"],
  "Turnip Boy Commits Tax Evasion": ["萝卜男孩逃税记"],
  "Two Point Campus": ["双点校园"],
  "Two Point Hospital": ["双点医院"],
  "Ultimate Chicken Horse": ["超级鸡马"],
  "Umineko": ["海猫鸣泣之时"],
  "Uncharted": ["神秘海域"],
  "Undertale": ["传说之下"],
  "Unpacking": ["搬家"],
  "Unrailed!": ["胡闹火车"],
  "Unravel": ["毛线小精灵"],
  "Unravel Two": ["毛线小精灵2"],
  "Untitled Goose Game": ["捣蛋鹅", "鹅作剧"],
  "V Rising": ["夜族崛起"],
  "VA-11 Hall-A": ["赛博朋克酒保行动"],
  "VA-11 Hall-A: Cyberpunk Bartender Action": ["赛博朋克酒保行动"],
  "Valheim": ["英灵神殿"],
  "Valorant": ["无畏契约", "瓦罗兰特"],
  "Vampire Survivors": ["吸血鬼幸存者"],
  "Wandering Sword": ["逸剑风云决"],
  "Warcraft": ["魔兽争霸"],
  "Watch Dogs": ["看门狗"],
  "We Were Here": ["我们曾在此"],
  "Webfishing": ["钓鱼佬"],
  "What Remains of Edith Finch": ["艾迪芬奇的记忆"],
  "Wildfrost": ["狂野霜寒"],
  "Witch Spring": ["魔女之泉"],
  "Wolfenstein": ["德军总部"],
  "World of Warcraft": ["魔兽世界"],
  "Wuchang: Fallen Feathers": ["明末 渊虚之羽"],
  "Wuthering Waves": ["鸣潮"],
  "X4: Foundations": ["X4 基石"],
  "XCOM": ["幽浮"],
  "Xenoblade": ["异度神剑"],
  "Xuan-Yuan Sword": ["轩辕剑"],
  "Yakuza": ["如龙"],
  "Zenless Zone Zero": ["绝区零"],
  "Zero Escape: The Nonary Games": ["极限脱出"],
  "Ōkami HD": ["大神"],
};

function cleanZh(s) {
  return String(s ?? "")
    .replace(/[™®©]/g, "")
    .replace(/[《》]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

async function main() {
  let byAppid = {};
  let byTitle = {};

  // 已有文件先并入，重跑不会丢掉上次抓到的结果。
  try {
    const prev = JSON.parse(readFileSync(OUT, "utf8"));
    if (prev.byAppid && typeof prev.byAppid === "object") byAppid = { ...prev.byAppid };
    if (prev.byTitle && typeof prev.byTitle === "object") byTitle = { ...prev.byTitle };
  } catch { /* 首次生成 */ }

  // 1) 通行译名表
  let hotAdded = 0;
  for (const [en, zhList] of Object.entries(HOT_ZH)) {
    const k = keyOf(en);
    if (!k) continue;
    const cur = new Set(byTitle[k] ?? []);
    for (const z of zhList) {
      const v = cleanZh(z);
      if (v) cur.add(v);
    }
    byTitle[k] = [...cur];
    hotAdded++;
  }
  console.log(`HOT_ZH: ${hotAdded} titles`);

  // 2) Steam 官方中文名（需要库里的 appid 映射）
  const db = new Database(DB_PATH, { readonly: true });
  const libRows = db.prepare("SELECT platform, title FROM library_items").all();
  const ratingRows = db.prepare("SELECT key, appid FROM steam_ratings WHERE appid IS NOT NULL").all();
  db.close();
  const appidByKey = new Map(ratingRows.map((r) => [r.key, r.appid]));
  const appids = new Set();
  const pairs = [];
  for (const r of libRows) {
    const k = keyOf(r.title);
    const appid = appidByKey.get(k);
    if (appid) {
      appids.add(appid);
      pairs.push({ title: r.title, key: k, appid });
    }
  }
  console.log(`library titles: ${libRows.length}, with appid: ${pairs.length}`);
  const missing = [...appids].filter((a) => !byAppid[a]);
  console.log(`Steam names to fetch: ${missing.length}`);
  for (let i = 0; i < missing.length; i += 60) {
    const chunk = missing.slice(i, i + 60);
    const input = {
      ids: chunk.map((a) => ({ appid: Number(a) })),
      context: { language: "schinese", country_code: "CN" },
      data_request: { include_basic_info: true },
    };
    const url =
      "https://api.steampowered.com/IStoreBrowseService/GetItems/v1/?input_json=" +
      encodeURIComponent(JSON.stringify(input));
    let ok = false;
    for (let attempt = 0; attempt < 3 && !ok; attempt++) {
      try {
        const res = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(20000) });
        if (!res.ok) continue;
        const data = await res.json();
        for (const it of data?.response?.store_items ?? []) {
          const name = cleanZh(it?.name);
          const id = String(it?.appid ?? "");
          if (!id || !name) continue;
          // 只收真正带汉字的官方名；纯英文与本地标题一致，没有搜索价值。
          if (/[\u4e00-\u9fff]/.test(name)) byAppid[id] = [name];
          else byAppid[id] = [];
        }
        ok = true;
      } catch {
        await new Promise((r) => setTimeout(r, 1200));
      }
    }
    if (!ok) console.log(`  batch ${i / 60 + 1} failed`);
    await new Promise((r) => setTimeout(r, 450));
  }
  // 按标题也回填一份：其它源（未来库条目）用标题即可命中官方中文名
  for (const p of pairs) {
    const names = byAppid[p.appid];
    if (!names || names.length === 0) continue;
    const cur = new Set(byTitle[p.key] ?? []);
    for (const n of names) cur.add(n);
    byTitle[p.key] = [...cur];
  }

  // 清掉空数组，减小文件体积
  for (const m of [byAppid, byTitle]) {
    for (const k of Object.keys(m)) {
      if (!m[k] || m[k].length === 0) delete m[k];
    }
  }

  const out = {
    generatedAt: new Date().toISOString(),
    source: "Steam IStoreBrowseService (schinese) + 通行中文译名表",
    byAppid,
    byTitle,
  };
  writeFileSync(OUT, JSON.stringify(out, null, 1) + "\n");
  const zhCount = Object.values(byTitle).filter((v) => v.some((x) => /[\u4e00-\u9fff]/.test(x))).length;
  console.log(`wrote ${OUT}: byAppid=${Object.keys(byAppid).length} byTitle=${Object.keys(byTitle).length} (with zh=${zhCount})`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
