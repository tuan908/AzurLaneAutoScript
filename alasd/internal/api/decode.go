package api

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"reflect"
	"strings"
)

// decodeJSON reads the request body, one JSON value, into dst. strict refuses fields that
// dst does not have; the contract allows them unless it says otherwise. Failures are
// API errors whose message names the field, like "instances.alas.stallMinutes must be an
// integer".
func decodeJSON(r *http.Request, dst any, strict bool) *apiError {
	mediatype, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if mediatype != "application/json" {
		return errBody(http.StatusUnsupportedMediaType, "unsupported_media_type", "Send Content-Type: application/json")
	}
	dec := json.NewDecoder(http.MaxBytesReader(nil, r.Body, maxBodyLen))
	if strict {
		dec.DisallowUnknownFields()
	}
	if err := dec.Decode(dst); err != nil {
		return decodeError(err)
	}
	if _, err := dec.Token(); !errors.Is(err, io.EOF) {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			return decodeError(err)
		}
		return badRequest("Body must be one JSON value")
	}
	return nil
}

func decodeError(err error) *apiError {
	var tooLarge *http.MaxBytesError
	if errors.As(err, &tooLarge) {
		return errBody(http.StatusRequestEntityTooLarge, "too_large",
			fmt.Sprintf("Body is larger than %d bytes", tooLarge.Limit))
	}
	var typeErr *json.UnmarshalTypeError
	if errors.As(err, &typeErr) {
		if typeErr.Field == "" {
			return badRequest("Body must be " + describe(typeErr.Type))
		}
		e := badRequest(fmt.Sprintf("%s must be %s", typeErr.Field, describe(typeErr.Type)))
		e.field = typeErr.Field
		return e
	}
	// encoding/json has no type for it: `json: unknown field "name"`
	if name, ok := strings.CutPrefix(err.Error(), "json: unknown field "); ok {
		return badRequest("Unknown field " + strings.Trim(name, `"`))
	}
	return badRequest("Body is not valid JSON")
}

// describe a Go type the way a JSON reader thinks of it.
func describe(t reflect.Type) string {
	for t.Kind() == reflect.Pointer {
		t = t.Elem()
	}
	switch t.Kind() {
	case reflect.Bool:
		return "true or false"
	case reflect.Int, reflect.Int8, reflect.Int16, reflect.Int32, reflect.Int64,
		reflect.Uint, reflect.Uint8, reflect.Uint16, reflect.Uint32, reflect.Uint64:
		return "an integer"
	case reflect.Float32, reflect.Float64:
		return "a number"
	case reflect.String:
		return "a string"
	case reflect.Slice, reflect.Array:
		return "a list"
	case reflect.Map, reflect.Struct:
		return "an object"
	default:
		return "valid JSON"
	}
}
