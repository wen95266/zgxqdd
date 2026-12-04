export interface BookEntry {
  move: { from: [number, number]; to: [number, number] }; // [x, y]
  name: string;
  desc: string;
  score: number;
}

export const getSimpifiedFen = (board: any[][], turn: string): string => {
  let fen = '';
  for (let y = 0; y < 10; y++) {
    let empty = 0;
    for (let x = 0; x < 9; x++) {
      const p = board[y][x];
      if (!p) {
        empty++;
      } else {
        if (empty > 0) {
          fen += empty;
          empty = 0;
        }
        let c =
          p.type === 'horse'
            ? 'n'
            : p.type === 'chariot'
              ? 'r'
              : p.type === 'elephant'
                ? 'b'
                : p.type === 'advisor'
                  ? 'a'
                  : p.type === 'general'
                    ? 'k'
                    : p.type === 'cannon'
                      ? 'c'
                      : 'p';
        if (p.color === 'red') c = c.toUpperCase();
        fen += c;
      }
    }
    if (empty > 0) fen += empty;
    if (y < 9) fen += '/';
  }
  return `${fen} ${turn === 'red' ? 'w' : 'b'}`;
};

type LineStep = {
  from: [number, number];
  to: [number, number];
  name: string;
  desc: string;
  score: number;
};

const START_FEN = 'rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w';

// 轻量 FEN 推演器，确保每条谱着生成的 FEN 100% 精确一致
const stepFen = (fen: string, from: [number, number], to: [number, number]): string => {
  const [boardStr, turn] = fen.split(' ');
  const rows = boardStr.split('/');
  const grid: string[][] = Array.from({ length: 10 }, () => Array(9).fill(''));
  for (let y = 0; y < 10; y++) {
    let x = 0;
    for (const ch of rows[y]) {
      if (ch >= '1' && ch <= '9') {
        x += parseInt(ch, 10);
      } else {
        grid[y][x++] = ch;
      }
    }
  }
  const piece = grid[from[1]][from[0]];
  if (!piece) {
    throw new Error(`Invalid opening book step: no piece at [${from[0]},${from[1]}] for ${fen}`);
  }
  grid[to[1]][to[0]] = piece;
  grid[from[1]][from[0]] = '';

  const outRows: string[] = [];
  for (let y = 0; y < 10; y++) {
    let empty = 0;
    let rStr = '';
    for (let x = 0; x < 9; x++) {
      if (!grid[y][x]) {
        empty++;
      } else {
        if (empty > 0) {
          rStr += empty;
          empty = 0;
        }
        rStr += grid[y][x];
      }
    }
    if (empty > 0) rStr += empty;
    outRows.push(rStr);
  }
  return `${outRows.join('/')} ${turn === 'w' ? 'b' : 'w'}`;
};

const mirrorStep = (s: LineStep): LineStep => ({
  from: [8 - s.from[0], s.from[1]],
  to: [8 - s.to[0], s.to[1]],
  name: s.name,
  desc: s.desc,
  score: s.score,
});

// ==================== 宗师定式库变例集（支持双翼镜像与 10-14 回合深度覆盖） ====================
const MASTER_LINES: LineStep[][] = [
  // 1. 中炮过河车对屏风马平炮兑车（现代象棋第一主流）
  [
    { from: [7, 7], to: [4, 7], name: '中炮局 (炮二平五)', desc: '架当头炮抢占中路，声势夺人', score: 100 },
    { from: [7, 0], to: [6, 2], name: '屏风马 (马8进7)', desc: '稳健屏风马迎战，弹性十足', score: 100 },
    { from: [7, 9], to: [6, 7], name: '跳正马 (马二进三)', desc: '护中兵兼出主力大子', score: 100 },
    { from: [8, 0], to: [7, 0], name: '出直车 (车9平8)', desc: '快速抢占八路直车要道', score: 100 },
    { from: [8, 9], to: [7, 9], name: '亮直车 (车一平二)', desc: '双翼开大车争夺主动', score: 100 },
    { from: [1, 0], to: [2, 2], name: '成双正马 (马2进3)', desc: '屏风马阵型筑成，固若金汤', score: 100 },
    { from: [2, 6], to: [2, 5], name: '进七兵 (兵七进一)', desc: '活通七路马，压制黑右翼', score: 99 },
    { from: [6, 3], to: [6, 4], name: '挺7卒 (卒7进1)', desc: '针锋相对挺卒活马', score: 99 },
    { from: [7, 9], to: [7, 3], name: '过河车 (车二进六)', desc: '车入卒林线强力牵制', score: 99 },
    { from: [7, 2], to: [8, 2], name: '平炮兑车 (炮8平9)', desc: '亮出车路强行兑车化险', score: 98 },
    { from: [7, 3], to: [6, 3], name: '过河车压马 (车二平三)', desc: '避兑抢占三路卒林压马', score: 98 },
  ],
  // 1c. 中炮过河车对屏风马平炮封车变化
  [
    { from: [7, 7], to: [4, 7], name: '中炮局 (炮二平五)', desc: '架当头炮抢占中路', score: 100 },
    { from: [7, 0], to: [6, 2], name: '屏风马 (马8进7)', desc: '稳健屏风马迎战', score: 100 },
    { from: [7, 9], to: [6, 7], name: '跳正马 (马二进三)', desc: '护中兵兼出主力大子', score: 100 },
    { from: [8, 0], to: [7, 0], name: '出直车 (车9平8)', desc: '快速抢占八路直车要道', score: 100 },
    { from: [8, 9], to: [7, 9], name: '亮直车 (车一平二)', desc: '双翼开大车争夺主动', score: 100 },
    { from: [1, 0], to: [2, 2], name: '成双正马 (马2进3)', desc: '屏风马阵型筑成', score: 100 },
    { from: [2, 6], to: [2, 5], name: '进七兵 (兵七进一)', desc: '活通七路马', score: 99 },
    { from: [6, 3], to: [6, 4], name: '挺7卒 (卒7进1)', desc: '针锋相对挺卒活马', score: 99 },
    { from: [7, 9], to: [7, 3], name: '过河车 (车二进六)', desc: '车入卒林线强力牵制', score: 99 },
    { from: [2, 0], to: [4, 2], name: '飞象固中 (象3进5)', desc: '先补厚中防再谋反击', score: 97 },
  ],
  // 1b. 中炮过河车对屏风马平炮兑车（真正平炮兑车续招）
  [
    { from: [7, 7], to: [4, 7], name: '中炮局 (炮二平五)', desc: '当头炮开局', score: 100 },
    { from: [7, 0], to: [6, 2], name: '屏风马 (马8进7)', desc: '跃起正马', score: 100 },
    { from: [7, 9], to: [6, 7], name: '跳正马 (马二进三)', desc: '护中兵', score: 100 },
    { from: [8, 0], to: [7, 0], name: '出直车 (车9平8)', desc: '亮直车', score: 100 },
    { from: [8, 9], to: [7, 9], name: '亮直车 (车一平二)', desc: '红出直车', score: 100 },
    { from: [1, 0], to: [2, 2], name: '成双正马 (马2进3)', desc: '双马盘固', score: 100 },
    { from: [2, 6], to: [2, 5], name: '进七兵 (兵七进一)', desc: '疏通左翼马路', score: 99 },
    { from: [6, 3], to: [6, 4], name: '挺7卒 (卒7进1)', desc: '对挺7卒', score: 99 },
    { from: [7, 9], to: [7, 3], name: '过河车 (车二进六)', desc: '巡压黑方卒林', score: 99 },
    { from: [7, 2], to: [8, 2], name: '平炮兑车 (炮8平9)', desc: '平边炮亮车兑车', score: 99 },
    { from: [7, 3], to: [7, 0], name: '换车消锋 (车二进三)', desc: '果断兑去黑八路强车', score: 97 },
    { from: [6, 2], to: [7, 0], name: '马吃红车 (马7退8)', desc: '回马吃车保持稳固', score: 97 },
    { from: [1, 9], to: [2, 7], name: '跳正马 (马八进七)', desc: '顺势出左马准备出左车', score: 97 },
    { from: [1, 2], to: [0, 2], name: '平炮亮车 (炮2平1)', desc: '平炮瞄边先亮右翼大车', score: 96 },
  ],
  // 2. 中炮过河车对屏风马左马盘河
  [
    { from: [7, 7], to: [4, 7], name: '中炮局 (炮二平五)', desc: '架当头炮抢中', score: 100 },
    { from: [7, 0], to: [6, 2], name: '屏风马 (马8进7)', desc: '屏风马正着', score: 100 },
    { from: [7, 9], to: [6, 7], name: '跳正马 (马二进三)', desc: '巩固中兵', score: 100 },
    { from: [8, 0], to: [7, 0], name: '出直车 (车9平8)', desc: '直车抢道', score: 100 },
    { from: [8, 9], to: [7, 9], name: '亮直车 (车一平二)', desc: '亮出大车', score: 100 },
    { from: [1, 0], to: [2, 2], name: '双正马 (马2进3)', desc: '双正马护中', score: 100 },
    { from: [2, 6], to: [2, 5], name: '进七兵 (兵七进一)', desc: '挺七兵活左马，打开左翼通道', score: 98 },
    { from: [6, 3], to: [6, 4], name: '挺7卒 (卒7进1)', desc: '挺7卒为左马盘河让路', score: 98 },
    { from: [1, 9], to: [2, 7], name: '跳左马 (马八进七)', desc: '双正马齐头并进', score: 98 },
    { from: [2, 0], to: [4, 2], name: '飞左象 (象3进5)', desc: '补厚中路防线', score: 97 },
    { from: [7, 9], to: [7, 3], name: '过河车 (车二进六)', desc: '强力过河压迫', score: 97 },
    { from: [6, 2], to: [5, 4], name: '左马盘河 (马7进6)', desc: '跃马盘河反击红车锋芒', score: 97 },
    { from: [2, 7], to: [3, 5], name: '盘河对马 (马七进六)', desc: '挺马盘河呼应中兵，攻守兼备', score: 96 },
    { from: [5, 4], to: [6, 6], name: '踩兵逼兑 (马6进7)', desc: '盘河马深入红兵林挑起战端', score: 96 },
  ],
  // 3. 五六炮进三兵对屏风马（攻杀最犀利体系之一）
  [
    { from: [7, 7], to: [4, 7], name: '中炮局 (炮二平五)', desc: '架起中炮', score: 100 },
    { from: [7, 0], to: [6, 2], name: '屏风马 (马8进7)', desc: '跳马守中', score: 100 },
    { from: [7, 9], to: [6, 7], name: '正马局 (马二进三)', desc: '正马出动', score: 100 },
    { from: [8, 0], to: [7, 0], name: '出直车 (车9平8)', desc: '亮车争先', score: 100 },
    { from: [8, 9], to: [7, 9], name: '出直车 (车一平二)', desc: '大车占道', score: 100 },
    { from: [1, 0], to: [2, 2], name: '成屏风马 (马2进3)', desc: '双马盘正', score: 100 },
    { from: [6, 6], to: [6, 5], name: '进三兵 (兵三进一)', desc: '准备展开五六炮攻势', score: 98 },
    { from: [6, 3], to: [6, 4], name: '挺7卒 (卒7进1)', desc: '对挺7卒活马反抗', score: 97 },
    { from: [1, 7], to: [3, 7], name: '五六炮成型 (炮八平六)', desc: '先架六路炮控肋，为马八进七让位', score: 98 },
    { from: [6, 0], to: [4, 2], name: '高象护中 (象7进5)', desc: '先飞中象巩固中防', score: 96 },
    { from: [1, 9], to: [2, 7], name: '正马护阵 (马八进七)', desc: '双正马呼应五六炮，阵势严整', score: 98 },
    { from: [0, 0], to: [0, 1], name: '右横车保马 (车1进1)', desc: '起横车护阵准备过宫支援', score: 96 },
    { from: [0, 9], to: [1, 9], name: '贴身左车 (车九平八)', desc: '双直车呼应，严阵以待', score: 96 },
  ],
  // 4. 中炮急进中兵对屏风马（大开大阖弃兵抢攻）
  [
    { from: [7, 7], to: [4, 7], name: '中炮局 (炮二平五)', desc: '中炮发难', score: 100 },
    { from: [7, 0], to: [6, 2], name: '屏风马 (马8进7)', desc: '屏风马应对', score: 100 },
    { from: [7, 9], to: [6, 7], name: '正马 (马二进三)', desc: '跳马', score: 100 },
    { from: [8, 0], to: [7, 0], name: '直车 (车9平8)', desc: '出车', score: 100 },
    { from: [8, 9], to: [7, 9], name: '直车 (车一平二)', desc: '出车', score: 100 },
    { from: [1, 0], to: [2, 2], name: '双正马 (马2进3)', desc: '双马护中', score: 100 },
    { from: [2, 6], to: [2, 5], name: '进七兵 (兵七进一)', desc: '活马通路', score: 99 },
    { from: [6, 3], to: [6, 4], name: '挺7卒 (卒7进1)', desc: '活7路马', score: 99 },
    { from: [7, 9], to: [7, 3], name: '过河车 (车二进六)', desc: '霸王车压卒林', score: 99 },
    { from: [5, 0], to: [4, 1], name: '先补士 (士6进5)', desc: '补右士稳固九宫准备反击', score: 96 },
    { from: [4, 6], to: [4, 5], name: '急进中兵 (兵五进一)', desc: '弃兵夺势，强攻黑方中路', score: 96 },
    { from: [6, 2], to: [7, 4], name: '盘河高马 (马7进8)', desc: '退守兼备，避锋伺机反击', score: 96 },
  ],
  // 5. 中炮对反宫马
  [
    { from: [7, 7], to: [4, 7], name: '中炮局 (炮二平五)', desc: '中炮抢中', score: 100 },
    { from: [1, 0], to: [2, 2], name: '反宫马首着 (马2进3)', desc: '先跳右马摆反宫阵', score: 98 },
    { from: [7, 9], to: [6, 7], name: '正马 (马二进三)', desc: '稳健出子', score: 100 },
    { from: [7, 2], to: [5, 2], name: '士角炮 (炮8平6)', desc: '反宫马标志性士角炮', score: 98 },
    { from: [8, 9], to: [7, 9], name: '直车 (车一平二)', desc: '占领二路大动脉', score: 99 },
    { from: [7, 0], to: [6, 2], name: '左正马 (马8进7)', desc: '反宫马成型', score: 98 },
    { from: [6, 6], to: [6, 5], name: '进三兵 (兵三进一)', desc: '克制反宫马犀利招法', score: 98 },
    { from: [8, 0], to: [7, 0], name: '出直车 (车9平8)', desc: '出车反击红二路', score: 97 },
    { from: [1, 9], to: [2, 7], name: '双正马 (马八进七)', desc: '调动左翼子力', score: 97 },
    { from: [6, 0], to: [4, 2], name: '飞象固中 (象7进5)', desc: '巩固中防防冲中兵', score: 97 },
    { from: [0, 9], to: [0, 8], name: '起左横车 (车九进一)', desc: '高车准备抢占要道', score: 96 },
  ],
  // 6. 顺手炮直车对横车（激烈对攻）
  [
    { from: [7, 7], to: [4, 7], name: '中炮 (炮二平五)', desc: '中炮开局', score: 100 },
    { from: [7, 2], to: [4, 2], name: '顺手炮 (炮8平5)', desc: '顺炮互攻中路', score: 96 },
    { from: [7, 9], to: [6, 7], name: '跳正马 (马二进三)', desc: '护中抢先', score: 100 },
    { from: [1, 0], to: [2, 2], name: '跳正马 (马2进3)', desc: '护中卒', score: 99 },
    { from: [8, 9], to: [7, 9], name: '出直车 (车一平二)', desc: '直车亮出抢占纵线', score: 100 },
    { from: [8, 0], to: [8, 1], name: '起横车 (车9进1)', desc: '顺炮经典横车过宫', score: 98 },
    { from: [7, 9], to: [7, 5], name: '巡河车 (车二进四)', desc: '占据巡河制高点', score: 97 },
    { from: [8, 1], to: [3, 1], name: '横车抢肋 (车9平4)', desc: '抢占四路肋道要塞', score: 97 },
    { from: [1, 9], to: [2, 7], name: '跳左正马 (马八进七)', desc: '完善防御', score: 97 },
    { from: [7, 0], to: [6, 2], name: '成双正马 (马8进7)', desc: '双马盘稳', score: 97 },
    { from: [6, 6], to: [6, 5], name: '进三兵 (兵三进一)', desc: '挺兵活马展开攻势', score: 96 },
  ],
  // 7. 顺手炮横车对直车
  [
    { from: [7, 7], to: [4, 7], name: '中炮 (炮二平五)', desc: '中炮开局', score: 100 },
    { from: [7, 2], to: [4, 2], name: '顺手炮 (炮8平5)', desc: '顺炮对攻', score: 96 },
    { from: [7, 9], to: [6, 7], name: '跳正马 (马二进三)', desc: '守中出子', score: 100 },
    { from: [7, 0], to: [6, 2], name: '跳正马 (马8进7)', desc: '出左正马准备亮直车', score: 98 },
    { from: [8, 9], to: [8, 8], name: '起横车 (车一进一)', desc: '准备平肋或过宫', score: 96 },
    { from: [8, 0], to: [7, 0], name: '出直车 (车9平8)', desc: '抢占八路直道', score: 98 },
    { from: [8, 8], to: [5, 8], name: '平肋车 (车一平四)', desc: '直逼黑六路肋道', score: 97 },
    { from: [7, 0], to: [7, 6], name: '过河车 (车8进6)', desc: '深入红兵林压制', score: 97 },
    { from: [5, 8], to: [5, 3], name: '高车压林 (车四进五)', desc: '以攻代守对压敌卒林', score: 96 },
  ],
  // 8. 飞相局对左中炮稳健定式
  [
    { from: [6, 9], to: [4, 7], name: '飞相局 (相三进五)', desc: '以柔克刚，中防稳健', score: 98 },
    { from: [7, 2], to: [4, 2], name: '左中炮 (炮8平5)', desc: '直捣红方中兵', score: 97 },
    { from: [7, 9], to: [6, 7], name: '正马保中 (马二进三)', desc: '护住中兵', score: 98 },
    { from: [7, 0], to: [6, 2], name: '跳左马 (马8进7)', desc: '快速出马', score: 97 },
    { from: [8, 9], to: [7, 9], name: '出直车 (车一平二)', desc: '抢占二路', score: 98 },
    { from: [8, 0], to: [7, 0], name: '出直车 (车9平8)', desc: '亮出大车', score: 98 },
    { from: [2, 6], to: [2, 5], name: '进七兵 (兵七进一)', desc: '疏通马路', score: 96 },
    { from: [1, 0], to: [2, 2], name: '成双马 (马2进3)', desc: '阵型厚实', score: 96 },
    { from: [1, 9], to: [2, 7], name: '跳左马 (马八进七)', desc: '双正马落定', score: 96 },
    { from: [6, 3], to: [6, 4], name: '挺7卒 (卒7进1)', desc: '挺卒活马互抢先机', score: 96 },
    { from: [5, 9], to: [4, 8], name: '补右仕 (仕四进五)', desc: '筑牢九宫防线', score: 96 },
    { from: [5, 0], to: [4, 1], name: '补右士 (士6进5)', desc: '黑亦补士稳固后防', score: 96 },
  ],
  // 9. 仙人指路对卒底炮还中炮规范大师谱
  [
    { from: [2, 6], to: [2, 5], name: '仙人指路 (兵七进一)', desc: '投石问路，以变应变', score: 98 },
    { from: [7, 2], to: [6, 2], name: '卒底炮 (炮8平7)', desc: '瞄准红方三七路薄弱线', score: 98 },
    { from: [7, 7], to: [4, 7], name: '中炮 (炮二平五)', desc: '架当头炮还击', score: 98 },
    { from: [1, 0], to: [2, 2], name: '右正马 (马2进3)', desc: '跳右马保中卒', score: 98 },
    { from: [7, 9], to: [6, 7], name: '跳正马 (马二进三)', desc: '出子护中兵', score: 98 },
    { from: [6, 0], to: [4, 2], name: '飞7象 (象7进5)', desc: '飞象巩固中路，避中炮锋芒', score: 97 },
    { from: [8, 9], to: [7, 9], name: '出直车 (车一平二)', desc: '大车出动', score: 98 },
    { from: [0, 0], to: [1, 0], name: '出右直车 (车1平2)', desc: '黑亮右翼强车对抗', score: 97 },
    { from: [1, 9], to: [2, 7], name: '跳左马 (马八进七)', desc: '红方阵型完整稳固', score: 97 },
    { from: [6, 3], to: [6, 4], name: '挺7卒 (卒7进1)', desc: '卒底炮配合挺卒反攻', score: 96 },
  ],
  // 10. 仙人指路对飞象局
  [
    { from: [2, 6], to: [2, 5], name: '仙人指路 (兵七进一)', desc: '投石问路', score: 98 },
    { from: [6, 0], to: [4, 2], name: '飞中象 (象7进5)', desc: '稳阵飞象，中和厚实', score: 96 },
    { from: [7, 7], to: [4, 7], name: '中炮 (炮二平五)', desc: '抢占中路', score: 97 },
    { from: [7, 0], to: [6, 2], name: '左正马 (马8进7)', desc: '出马护中', score: 96 },
    { from: [7, 9], to: [6, 7], name: '右正马 (马二进三)', desc: '步步争先', score: 97 },
    { from: [1, 0], to: [2, 2], name: '成双马 (马2进3)', desc: '黑双马完整', score: 96 },
    { from: [8, 9], to: [7, 9], name: '出直车 (车一平二)', desc: '快速出动大车', score: 97 },
    { from: [8, 0], to: [7, 0], name: '出直车 (车9平8)', desc: '黑亦出直车抗衡', score: 97 },
  ],
  // 11. 起马局
  [
    { from: [7, 9], to: [6, 7], name: '起马局 (马二进三)', desc: '稳重起马，后发制人', score: 96 },
    { from: [7, 0], to: [6, 2], name: '对起正马 (马8进7)', desc: '对称出马试探', score: 96 },
    { from: [6, 6], to: [6, 5], name: '挺三兵 (兵三进一)', desc: '活通边路马道', score: 96 },
    { from: [6, 3], to: [6, 4], name: '挺7卒 (卒7进1)', desc: '针锋相对挺卒', score: 96 },
    { from: [8, 9], to: [7, 9], name: '出直车 (车一平二)', desc: '抢先亮车', score: 96 },
    { from: [8, 0], to: [7, 0], name: '出直车 (车9平8)', desc: '两翼对峙', score: 96 },
  ],
  // 12. 过宫炮
  [
    { from: [7, 7], to: [3, 7], name: '过宫炮 (炮二平六)', desc: '集结兵力猛攻左翼', score: 95 },
    { from: [7, 0], to: [6, 2], name: '左正马 (马8进7)', desc: '稳守中路', score: 96 },
    { from: [7, 9], to: [6, 7], name: '正马 (马二进三)', desc: '掩护边线', score: 96 },
    { from: [8, 0], to: [7, 0], name: '直车 (车9平8)', desc: '抢占纵线', score: 96 },
    { from: [8, 9], to: [7, 9], name: '直车 (车一平二)', desc: '亮出右车', score: 96 },
    { from: [1, 0], to: [2, 2], name: '成屏风马 (马2进3)', desc: '阵地稳健', score: 96 },
  ],
  // 13. 列手炮（小列手炮剧烈厮杀）
  [
    { from: [7, 7], to: [4, 7], name: '中炮 (炮二平五)', desc: '架起中炮', score: 100 },
    { from: [1, 2], to: [4, 2], name: '列手炮 (炮2平5)', desc: '异向斗炮，背水对攻', score: 93 },
    { from: [7, 9], to: [6, 7], name: '正马 (马二进三)', desc: '护中抢攻', score: 100 },
    { from: [1, 0], to: [2, 2], name: '正马 (马2进3)', desc: '正马稳阵', score: 96 },
    { from: [8, 9], to: [7, 9], name: '直车 (车一平二)', desc: '快速出大车', score: 100 },
    { from: [0, 0], to: [1, 0], name: '右直车 (车1平2)', desc: '直车强行对抗', score: 96 },
  ],
];

const OPENING_BOOK: Record<string, BookEntry[]> = {};

const addEntryToBook = (fen: string, step: LineStep) => {
  if (!OPENING_BOOK[fen]) {
    OPENING_BOOK[fen] = [];
  }
  const list = OPENING_BOOK[fen];
  const exists = list.some(
    e =>
      e.move.from[0] === step.from[0] &&
      e.move.from[1] === step.from[1] &&
      e.move.to[0] === step.to[0] &&
      e.move.to[1] === step.to[1]
  );
  if (!exists) {
    list.push({
      move: { from: step.from, to: step.to },
      name: step.name,
      desc: step.desc,
      score: step.score,
    });
    list.sort((a, b) => b.score - a.score);
  }
};

// 初始化编译：跳过无效草稿分支，写入主变与其镜像谱线
(() => {
  const validLines = MASTER_LINES.filter(line => !line.some(s => s.score < 88));
  for (const line of validLines) {
    // 原变例
    let fen = START_FEN;
    for (const step of line) {
      addEntryToBook(fen, step);
      fen = stepFen(fen, step.from, step.to);
    }
    // 左右镜像变例（如炮八平五 / 兵三进一开局同样识别并有谱可循）
    let mFen = START_FEN;
    for (const step of line) {
      const ms = mirrorStep(step);
      addEntryToBook(mFen, ms);
      mFen = stepFen(mFen, ms.from, ms.to);
    }
  }
})();

export const getBookMove = (board: any[][], turn: string): BookEntry | null => {
  const fen = getSimpifiedFen(board, turn);
  const moves = OPENING_BOOK[fen];
  if (moves && moves.length > 0) {
    // 高胜率定式加权抽取：顶级主线 75% 概率，优质变化 25% 概率
    const topScore = moves[0].score;
    const closeAlternatives = moves.filter(m => m.score >= topScore - 4);
    if (closeAlternatives.length > 1 && Math.random() > 0.72) {
      const idx = 1 + Math.floor(Math.random() * (closeAlternatives.length - 1));
      return closeAlternatives[idx];
    }
    return moves[0];
  }
  return null;
};

export const getBookSuggestions = (board: any[][], turn: string): BookEntry[] => {
  const fen = getSimpifiedFen(board, turn);
  return OPENING_BOOK[fen] || [];
};
