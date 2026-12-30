# Branches, errors and loops.
def grade:
  if . >= 90 then "high"
  elif . >= 50 then "middle"
  else "low"
  end;

def positive: if . < 0 then error("negative: \(.)") end;

(.score | grade) as $grade
| (try (.score | positive) catch "failed: \(.)") as $checked
| (.when | try fromdate catch null) as $when
| [
    foreach .readings[] as $r (0; . + $r),
    foreach .readings[] as {value: $v, at: $t} (
      {sum: 0, count: 0};
      .sum += $v | .count += 1;
      {at: $t, mean: (.sum / .count)}
    )
  ] as $means
| first(label $out | .readings[] | if . > 100 then ., break $out else empty end) as $spike
| [limit(5; repeat(1))] as $ones
| [range(0; 10; 2)] as $evens
| [.score | while(. > 1; . / 2)] as $halves
| {$grade, $checked, $when, $means, $spike, $ones, $evens, $halves}
| if type == "object" and (has("grade") | not) or .grade == null
  then error
  else .
  end
