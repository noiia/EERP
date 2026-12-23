// Package store is ocr-service's minimal S3 read client: the worker
// fetches objects itself with its own credentials, so no S3 secret ever
// travels in a NATS message or HTTP body. It mirrors
// core/internal/pictures/storage.go's minio setup.
package store

import (
	"context"
	"fmt"
	"io"
	"net/url"

	"github.com/minio/minio-go/v7"
	"github.com/minio/minio-go/v7/pkg/credentials"
)

// Store reads objects from an S3-compatible endpoint. Get returns the
// object's bytes and its content type.
type Store interface {
	Get(ctx context.Context, bucket, key string) ([]byte, string, error)
}

// Config configures NewS3Store. Endpoint carries an explicit scheme:
// https selects a secure (TLS) connection, anything else is plain HTTP.
type Config struct {
	Endpoint  string
	Region    string
	Bucket    string
	AccessKey string
	SecretKey string
}

type s3Store struct {
	client *minio.Client
	bucket string // default when Get is called with an empty bucket
}

// NewS3Store builds a Store from static V4 credentials.
func NewS3Store(cfg Config) (Store, error) {
	if cfg.Endpoint == "" {
		return nil, fmt.Errorf("store: endpoint is required")
	}
	endpoint, err := url.Parse(cfg.Endpoint)
	if err != nil {
		return nil, fmt.Errorf("store: parse endpoint: %w", err)
	}
	if endpoint.Host == "" {
		return nil, fmt.Errorf("store: endpoint %q has no host", cfg.Endpoint)
	}
	client, err := minio.New(endpoint.Host, &minio.Options{
		Creds:  credentials.NewStaticV4(cfg.AccessKey, cfg.SecretKey, ""),
		Secure: endpoint.Scheme == "https",
		Region: cfg.Region,
	})
	if err != nil {
		return nil, fmt.Errorf("store: build s3 client: %w", err)
	}
	return &s3Store{client: client, bucket: cfg.Bucket}, nil
}

func (s *s3Store) Get(ctx context.Context, bucket, key string) ([]byte, string, error) {
	if key == "" {
		return nil, "", fmt.Errorf("store: key is required")
	}
	if bucket == "" {
		bucket = s.bucket
	}
	if bucket == "" {
		return nil, "", fmt.Errorf("store: bucket is required")
	}
	obj, err := s.client.GetObject(ctx, bucket, key, minio.GetObjectOptions{})
	if err != nil {
		return nil, "", fmt.Errorf("store: get %s/%s: %w", bucket, key, err)
	}
	defer obj.Close()
	// GetObject is lazy: Stat forces the first round-trip so a missing
	// object surfaces here (as a typed error) instead of midway through
	// reading, and yields the content type.
	info, err := obj.Stat()
	if err != nil {
		return nil, "", fmt.Errorf("store: stat %s/%s: %w", bucket, key, err)
	}
	data, err := io.ReadAll(obj)
	if err != nil {
		return nil, "", fmt.Errorf("store: read %s/%s: %w", bucket, key, err)
	}
	return data, info.ContentType, nil
}
