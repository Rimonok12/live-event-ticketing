"""Bootstraps Django before starting the RQ worker."""

import os

import django
from redis import Redis
from rq import Worker


def main() -> None:
    os.environ.setdefault("DJANGO_SETTINGS_MODULE", "config.settings")
    django.setup()

    from django.conf import settings

    conn = Redis.from_url(settings.REDIS_URL)
    worker = Worker([settings.RQ_QUEUE_NAME], connection=conn)
    worker.work(with_scheduler=True)


if __name__ == "__main__":
    main()
