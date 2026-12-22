// conv-524 LYRIC-RANK-EVAL — the stored query set (Dawn-App-Playbook §F "Lyric search: original
// artist, original song, rank one"). Each case is a lyric FRAGMENT a person would type, and the
// ORIGINAL recording it belongs to: the original artist's original song must be the search
// ranker's rank-1 row; covers, live takes and lyric videos sit below it.
//
// `artists` / `titles` are alias lists (script-folded + normalized before compare), because the
// catalogs credit the same act several ways (何韻詩 / HOCC / Denise Ho). An alias is the SAME act,
// never a different performer — a cover act must never be listed here.
//
// Adding a case: add it here, then `LYRIC_EVAL_CAPTURE=1 pnpm vitest --run src/lib/eval` records
// its live pool into lyric-rank-pools/ so the deterministic gate replays it.
export interface LyricCase {
	id: string;
	query: string;
	artists: string[];
	titles: string[];
}

export const LYRIC_CASES: LyricCase[] = [
	{ id: 'qinghuaci', query: '天青色等煙雨而我在等你', artists: ['周杰倫', 'Jay Chou'], titles: ['青花瓷'] },
	{ id: 'muwen', query: '如果一手鋸開枯樹木', artists: ['何韻詩', 'HOCC', 'Denise Ho'], titles: ['木紋', 'Mu Wen'] },
	{ id: 'qingtian', query: '故事的小黃花從出生那年就飄著', artists: ['周杰倫', 'Jay Chou'], titles: ['晴天'] },
	{ id: 'pingfan', query: '我曾經跨過山和大海也穿過人山人海', artists: ['朴樹', 'Pu Shu'], titles: ['平凡之路'] },
	{ id: 'weilai', query: '你是不是像我在太陽下低頭流著汗水', artists: ['張雨生', 'Tommy Chang'], titles: ['我的未來不是夢'] },
	{ id: 'houlai', query: '後來我總算學會了如何去愛', artists: ['劉若英', 'Rene Liu'], titles: ['後來'] },
	{ id: 'haikuo', query: '原諒我這一生不羈放縱愛自由', artists: ['Beyond'], titles: ['海闊天空'] },
	{ id: 'xihuanni', query: '喜歡你那雙眼動人笑聲更迷人', artists: ['Beyond'], titles: ['喜歡你'] },
	{ id: 'siledou', query: '死了都要愛不淋漓盡致不痛快', artists: ['信樂團', 'Shin'], titles: ['死了都要愛'] },
	{ id: 'xiaoniao', query: '我是一隻小小小小鳥想要飛卻怎麼樣也飛不高', artists: ['趙傳', 'Chao Chuan'], titles: ['我是一隻小小鳥'] },
	{ id: 'shanghaitan', query: '浪奔浪流萬里滔滔江水永不休', artists: ['葉麗儀', 'Frances Yip'], titles: ['上海灘'] },
	{ id: 'dang', query: '讓我們紅塵作伴活得瀟瀟灑灑', artists: ['動力火車', 'Power Station'], titles: ['當'] }
];
