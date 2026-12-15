# 浏览器和弦推断

原谱标记和精校优先。未标注的时间段先由 web/harmony.js 搜索边界与候选和弦。web/harmony-refine.js 仅在有吉他音色发声的片段复核，遇到持续低音上的节奏吉他换形时也会检查是否漏切。没有吉他声部时直接使用第一阶段的结果。

## 模型

- 每个候选根音共享同一个网络。输入为 46 组十二音级特征与 12 个曲风、节拍和声部统计量，隐层宽度 128 和 64，输出根音分值、25 类和弦性质和 12 种相对低音。输出层顺序必须与 web/harmony-features.js 一致。对于有转位可能的低音，还会使用上一版网络的低音输出。它读取前 24 组特征和 12 个统计量，通常只检查选中的根音，遇到大六和弦与小七和弦同音时还会比较两种根音。
- 浏览器按输出通道解码 int8 权重，用 JavaScript 在本地计算。不依赖在线模型或 Python。模型的候选仍要通过实际音符、和弦构成音、低音和明确指法的检查。
- 使用私有 GP 样本 6,185 份，按规范化曲名分成 5,253 组，共 425,577 处标注。无法映射到 25 类的 12,594 处只计算根音和低音的损失。开发集另有 304 组、28,893 处标注。训练使用 16 轮余弦学习率计划的前 4 轮，转位复核网络沿用原先的 6 轮和损失权重。开发集用于选轮和规则比较，另用手写谱例与两批历史回归集排查错误。
- 该模型没有专门训练钢琴独奏、变调夹按法或非标准调弦。统计只衡量和谱面标记的吻合度，无法判定所有合理的等价和声解释。再次迭代时应另留新样本评估。

## 低音判断与指标

- 把上层音符、前后两拍的低音线条、较宽的和声背景和当前调中心分别输入模型。联合比较候选根音、类型和低音。模型只在播放的音符中寻找根音，不能凭空添加三音或扩展音。
- 先核对扫弦指法和实际低音，再检查节奏吉他与贝斯的同步换音。持续和弦下单独经过的贝斯音不会自动触发每一拍重新切分。没有独立贝斯时会检查低音保持、上方短暂换指法的情况。
- slash 是所有指定低音的严格标注匹配率。inversion 只统计低音属于和弦且不同于根音的转位，foreignBass 只统计和弦外低音。这两组排除词典无法判断的类型。
- slashSound 另行比较构成音集合与指定低音，允许 Am/F 与 Fmaj7 等同音写法，但不会改变严格指标。falseSlash 统计没有斜杠的标记被加上斜杠的比例，即使根音或类型不同也计入。所有 byWork 先按谱再按曲目平均。

## 本地复现

在项目根目录运行，需要 Node.js 24、项目依赖、Python 3.10+、NumPy、PyTorch。sets.json 对应 2026-12-15 的 587 个私有曲库包，仅含编号。原谱、缓存、逐曲结果与训练矩阵留在本机。准备阶段可以在目录参数后传入从 0 开始的分片号与总分片数，所有分片都结束后再生成特征。

```powershell
$packs = 'local-data/曲库/GTP导入-20261215/packs'
$baseline = 'work/harm/next/base/harmony.js'
node tools/harmony/prepare.mjs $packs
node tools/harmony/data.mjs train tune
python tools/harmony/train.py
python tools/harmony/train.py --bass
Get-FileHash work/harm/harmony-bass.js, web/harmony-bass.js
Get-FileHash work/harm/harmony-weights.js, web/harmony-weights.js
node tools/harmony/evaluate.mjs validation $baseline
node tools/harmony/evaluate.mjs previous $baseline
```

两个训练命令分别在 work/harm 下生成 harmony-weights.js 和 harmony-bass.js。评测读取 web 下正在使用的模型。替换模型时先核对文件并运行 npm test，不同设备和 PyTorch 版本可能有数值差异。评测基线需要保留原模块的相对依赖。

新验证集排除训练集、开发集和旧测试集中的同名、同文件及相同音符序列。用完整声部的时间、音高和连音计算指纹，忽略声部顺序。旧测试集 previous 还会排除和原开发包音符指纹相同的版本。若要完全匹配上次 514 首的评测口径，直接从曲库包还原，隐藏标记后执行下列命令。

```powershell
$s = Get-Content -Raw tools/harmony/sets.json | ConvertFrom-Json
node tools/bench-harmony.mjs $packs "--packs=$($s.previous -join ',')" "--exclude=$($s.dev -join ',')" "--baseline=$baseline"
```
