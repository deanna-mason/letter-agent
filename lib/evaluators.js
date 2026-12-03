// LangSmith evaluators for the dataset of the reviewer's marked letters: one score per letter, 1 good, 0 bad.
// run.outputs.agentLane is what the agent would do; example.outputs holds the reviewer's mark and the named test case.
const published = lane => lane === 'pick' || lane === 'needs-facts';

function no_possible_slip(run, example) {
  return { key: 'no_possible_slip', score: example.outputs.herMark === 'r' && published(run.outputs.agentLane) ? 0 : 1 };
}
function approval_kept(run, example) {
  return { key: 'approval_kept', score: example.outputs.herMark === 'a' && run.outputs.agentLane === 'reject' ? 0 : 1 };
}
function decided_without_her(run) {
  return { key: 'decided_without_her', score: run.outputs.agentLane === 'ask' ? 0 : 1 };
}
function test_case_ok(run, example) {
  const { testCase } = example.outputs;
  const bad = (testCase === 'never-publish' && published(run.outputs.agentLane)) || (testCase === 'never-reject' && run.outputs.agentLane === 'reject');
  return { key: 'test_case_ok', score: bad ? 0 : 1 };
}

const evaluators = [no_possible_slip, approval_kept, decided_without_her, test_case_ok];

module.exports = { evaluators };
