#pragma once
#include "CoreMinimal.h"
#include "MyActor.generated.h"

UENUM(BlueprintType)
enum class EFoo : uint8 { A UMETA(DisplayName="甲"), B };

UINTERFACE(MinimalAPI, Blueprintable)
class UMyInterface : public UInterface { GENERATED_BODY() };

class MYGAME_API IMyInterface
{
	GENERATED_BODY()
public:
	UFUNCTION(BlueprintNativeEvent, Category="X, Y")
	void DoIt(int32 Value);
};

/** 中文注释 UCLASS(NotATag) */
UCLASS(Blueprintable, BlueprintType, meta=(Foo="中文)"))
class MYGAME_API AMyActor : public AActor, public IMyInterface
{
	GENERATED_BODY()
public:
	UPROPERTY(EditAnywhere, BlueprintReadWrite) float Speed = 1.f;
	UFUNCTION(BlueprintCallable) virtual void Tick(float Dt) override;
	virtual void DoIt_Implementation(int32 Value) override;
	UFUNCTION(Server, Reliable) void ServerFire();
#if WITH_EDITOR
	virtual void PostEditChangeProperty(FPropertyChangedEvent& E) override;
#endif
	void Local() const { int x = 0; }
};

namespace Foo { namespace Bar {
struct FThing : public FBase { int a; };
template<typename T> class TBox : public TBase<T>, protected Foo::TOther<T> {};
} }
namespace A::B { class FNested : public ::Global::FRoot {}; }
class FBroken : public { int ;
class FAfterBroken : public FOk {};
