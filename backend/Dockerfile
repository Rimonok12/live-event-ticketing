FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential \
    libpq-dev \
    && rm -rf /var/lib/apt/lists/*

COPY pyproject.toml ./
RUN pip install --no-cache-dir --upgrade pip && \
    pip install --no-cache-dir \
      "Django>=5.1,<5.2" \
      "djangorestframework>=3.15" \
      "django-cors-headers>=4.4" \
      "channels>=4.1" \
      "channels-redis>=4.2" \
      "daphne>=4.1" \
      "psycopg[binary]>=3.2" \
      "redis>=5.0" \
      "rq>=1.16" \
      "whitenoise>=6.7" \
      "pytest>=8.3" \
      "pytest-django>=4.9" \
      "ruff>=0.6"

COPY . .

EXPOSE 8000

CMD ["sh", "-c", "python manage.py migrate --noinput && python manage.py seed_demo && daphne -b 0.0.0.0 -p 8000 config.asgi:application"]
