"""The background job registry: running -> done | failed, progress, copies for readers, a bounded history."""
import threading
import time

from core.jobs import JobRegistry


def wait_finished(registry: JobRegistry, job_id: str, timeout: float = 5.0):
    end = time.time() + timeout
    while time.time() < end:
        job = registry.get(job_id)
        if job is not None and job.status != "running":
            return job
        time.sleep(0.01)
    raise AssertionError("the job did not finish in time")


def test_a_job_runs_in_the_background_and_ends_done_with_its_result():
    registry, release = JobRegistry(), threading.Event()

    def fn(progress):
        progress(0, 3, "starting")
        release.wait(5)
        progress(3, 3, "last step")
        return {"removed": 3}

    job = registry.submit("demo", fn)
    assert (job.kind, job.status) == ("demo", "running")  # submit returned before fn finished
    release.set()
    done = wait_finished(registry, job.id)
    assert (done.status, done.done, done.total, done.message) == ("done", 3, 3, "last step")
    assert done.result == {"removed": 3} and done.error is None


def test_progress_is_visible_while_the_job_runs():
    registry, seen, release = JobRegistry(), threading.Event(), threading.Event()

    def fn(progress):
        progress(2, 5, "halfway")
        seen.set()
        release.wait(5)

    job = registry.submit("demo", fn)
    assert seen.wait(5)
    running = registry.get(job.id)
    assert (running.status, running.done, running.total, running.message) == ("running", 2, 5, "halfway")
    release.set()
    assert wait_finished(registry, job.id).result is None


def test_an_exception_ends_the_job_failed_with_a_readable_error_without_paths():
    registry = JobRegistry()

    def fn(progress):
        raise OSError("cannot delete /some/private/folder/file.txt")

    failed = wait_finished(registry, registry.submit("demo", fn).id)
    assert failed.status == "failed" and failed.result is None
    assert failed.error.startswith("OSError") and "file.txt" in failed.error and "/some/private" not in failed.error


def test_a_finished_job_never_changes_again():
    registry, late = JobRegistry(), []

    def fn(progress):
        late.append(progress)
        return {"ok": True}

    done = wait_finished(registry, registry.submit("demo", fn).id)
    late[0](9, 9, "too late")
    assert registry.get(done.id) == done


def test_an_unknown_id_is_none():
    assert JobRegistry().get("nope") is None


def test_only_the_last_finished_jobs_are_kept_and_running_ones_always():
    registry, hold = JobRegistry(keep_finished=3), threading.Event()
    running = registry.submit("long", lambda progress: hold.wait(5))
    ids = []
    for _ in range(6):
        ids.append(registry.submit("quick", lambda progress: None).id)
        time.sleep(0.05)  # each quick job finishes (and the registry prunes) before the next starts
    kept = [i for i in ids if registry.get(i) is not None]
    assert len(kept) <= 3 and kept == ids[-len(kept):]
    assert registry.get(running.id).status == "running"
    hold.set()
