-- 游戏库搜索：Steam 官方简体中文名缓存（libraryRatings 分批抓，listLibrary 读出做别名）。
-- null = 未查；空串 = 查过但没有官方中文名；非空 = 官方中文名。
ALTER TABLE `steam_ratings` ADD COLUMN `name_zh` text;
