-- 重写 iOS 移植版识别规则（版本后缀、所有格前缀、跨区检索、破折号收紧）。
-- 旧结果里既有漏判（"XCOM 2 Collection" 没认出来）也有误判
-- （"Rime" 被指到同名的小解谜游戏 "Rime - room escape game -"），
-- 所以这一版直接清空重扫：ios_app_id / ios_name 置空、时间戳归零。
-- libraryRatings 每次打开库会分批补，命中后写回。
UPDATE `steam_ratings`
SET `ios_app_id` = NULL,
    `ios_name` = NULL,
    `ios_checked_at` = 0;
