from langchain_core.runnables import RunnableLambda

from core.retrieval.query_translation import (
    StandaloneQuestion,
    SubQueries,
    rewrite_followup,
    split_question,
)

HISTORY = [
    {"role": "user", "content": "Which API creates a refund?"},
    {"role": "assistant", "content": "POST /v2/payments/{paymentId}/refunds."},
]


class FakeChat:
    """Stands in for a chat model: `with_structured_output(schema)` returns a runnable with a fixed answer."""

    def __init__(self, answer=None, error=None):
        self.answer, self.error, self.calls, self.prompts = answer, error, 0, []

    def with_structured_output(self, schema):
        def run(prompt_value):
            self.calls += 1
            self.prompts.append(prompt_value.to_string())
            if self.error:
                raise self.error
            return self.answer

        return RunnableLambda(run)


def test_rewrite_followup_uses_history():
    llm = FakeChat(StandaloneQuestion(question="Which API creates a refund for mobile?"))
    assert rewrite_followup(HISTORY, "and for mobile?", llm) == "Which API creates a refund for mobile?"
    assert "refund" in llm.prompts[0] and "and for mobile?" in llm.prompts[0]


def test_rewrite_followup_standalone_unchanged():
    q = "Who owns POST /v2/checkout?"
    llm = FakeChat(StandaloneQuestion(question=q))
    assert rewrite_followup(HISTORY, q, llm) == q


def test_rewrite_followup_no_history_skips_model():
    llm = FakeChat(StandaloneQuestion(question="should not be used"))
    assert rewrite_followup([], "and for mobile?", llm) == "and for mobile?"
    assert llm.calls == 0


def test_rewrite_followup_failure_or_blank_falls_back():
    assert rewrite_followup(HISTORY, "and mobile?", FakeChat(error=RuntimeError("boom"))) == "and mobile?"
    assert rewrite_followup(HISTORY, "and mobile?", FakeChat(StandaloneQuestion(question="  "))) == "and mobile?"


def test_rewrite_followup_accepts_tuples_and_limits_turns():
    llm = FakeChat(StandaloneQuestion(question="full"))
    long = [("user", f"message {i}") for i in range(20)]
    rewrite_followup(long, "next?", llm)
    assert "message 19" in llm.prompts[0] and "message 0\n" not in llm.prompts[0]


def test_split_question_broad():
    qs = ["refund API", "saved card API", "notification API"]
    llm = FakeChat(SubQueries(queries=qs))
    assert split_question("What APIs do I need for refunds to saved cards with notifications?", llm) == qs


def test_split_question_caps_at_three_and_dedupes():
    llm = FakeChat(SubQueries(queries=["a", "a", "b", "c", "d"]))
    assert split_question("broad", llm) == ["a", "b", "c"]


def test_split_question_simple_returns_question():
    q = "Who owns POST /v2/checkout?"
    assert split_question(q, FakeChat(SubQueries(queries=[]))) == [q]
    assert split_question(q, FakeChat(SubQueries(queries=["only one"]))) == [q]
    assert split_question(q, FakeChat(error=RuntimeError("boom"))) == [q]
