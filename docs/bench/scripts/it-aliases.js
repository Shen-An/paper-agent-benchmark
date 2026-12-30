// I-T 轨证据门控用：论文简称/中文指代 → 语料 slug。
// 只覆盖冻结语料（28 篇）内论文；新增论文时随 paper-index 一起补。
'use strict';

module.exports = {
  'explaining-and-harnessing-adversarial-examples': ['FGSM', 'I-FGSM', 'Explaining and Harnessing'],
  'adversarial-examples-in-the-physical-world': ['物理世界', 'Physical World'],
  'boosting-adversarial-attacks-with-momentum': ['MI-FGSM', 'Momentum', '动量'],
  'improving-transferability-of-adversarial-examples-with-input-diversity': ['DIM', 'Input Diversity', '输入多样性'],
  'nesterov-accelerated-gradient-and-scale-invariance-for-adversarial-attacks': ['NI-FGSM', 'Nesterov', '尺度不变'],
  'admix-enhancing-transferability-adversarial-attacks': ['Admix'],
  'fia-feature-importance-aware-attack': ['FIA', 'Feature Importance-aware'],
  'frequency-domain-model-augmentation': ['FDA', 'SSA', 'Frequency Domain Model Augmentation', '频域'],
  'naa-neuron-attribution-based-attack': ['NAA', 'Neuron Attribution', '神经元归因'],
  'block-shuffle-and-rotation': ['BSR', 'Block Shuffle', '块级'],
  'structure-invariant-transformation': ['SIT', 'Structure Invariant'],
  'danaa-double-adversarial-neuron-attribution': ['DANAA'],
  'boosting-the-transferability-of-adversarial-attacks-with-global-momentum-initialization': ['GMI', 'Global Momentum Initialization', '全局动量'],
  'augmentation-in-hypothesis-space': ['OPS', 'Hypothesis Space', '假设空间'],
  'leveraging-spatial-invariance-to-boost-adversarial-transferability': ['SID', 'Spatial Invariance', '空间不变'],
  'component-wise-transformation': ['CWT', 'Component-Wise'],
  'disrupting-semantic-and-abstract-features': ['DSAF', 'Semantic and Abstract'],
  'enabling-heterogeneous-adversarial-transferability-via-feature-permutation-attacks': ['FPA', 'Feature Permutation'],
  'mfaa-multi-feature-attention-attack': ['MFAA', 'Multi-Feature Attention'],
  'p2fa-pixel2feature-attack': ['P2FA', 'Pixel2Feature'],
  'boosting-adversarial-transferability-against-defenses-via-multi-scale-transformation': ['MST', 'Multi-Scale Transformation'],
  'boosting-the-local-invariance-for-better-adversarial-transferability': ['Local Invariance', '局部不变'],
  'improving-adversarial-transferability-with-local-perturbation-augmentation': ['LPA', 'Local Perturbation'],
  'frontend-response-oriented-input-transformation': ['FRO', 'Frontend Response'],
  'optiencode-vit-blackbox-transfer': ['OptiEncode'],
  'perspective-invariant-attack': ['Perspective-Invariant'],
  'translation-invariant-attack': ['Translation-Invariant'],
  'black-box-feature-attacks': ['Black-box Feature'],
};
